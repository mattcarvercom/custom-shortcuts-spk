'use strict';
// Outbound requests made by the package on behalf of an administrator: the liveness check and "fetch from address".
// Both talk to addresses the administrator typed, so private and local addresses are allowed on purpose. What keeps this
// safe is what the requests can do: http and https only, a short timeout, a byte limit, a few redirects at most, no
// cookies or credentials, and nothing is ever sent anywhere except the address itself.

const http = require('node:http');
const https = require('node:https');
const Rules = require('./web/validate.js');

// A reverse proxy always accepts the connection and answers 502 when the service behind it is stopped, so these
// answers mean "not there" even though something replied. 520-524 are Cloudflare's version of the same thing.
const GATEWAY_DOWN = new Set([502, 503, 504, 520, 521, 522, 523, 524]);
const UA = 'Custom-Shortcuts/1 (+https://github.com/mattcarvercom/custom-shortcuts-spk)';

function request(urlStr, { method = 'GET', timeout = 5000, accept = '*/*' } = {}, onResponse) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch { return reject(new Error('invalid address')); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('only http and https addresses are allowed'));
    const mod = u.protocol === 'https:' ? https : http;
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
    const req = mod.request(u, { method, agent: false, rejectUnauthorized: false, headers: { 'User-Agent': UA, Accept: accept, Connection: 'close' } }, (res) => {
      Promise.resolve(onResponse(res, req)).then(v => finish(resolve, v), e => finish(reject, e));
    });
    const timer = setTimeout(() => { req.destroy(new Error('timed out')); }, timeout);
    req.on('error', (e) => finish(reject, e));
    req.end();
  });
}

const reasonOf = (e) => (e && (e.code || e.message)) ? String(e.code || e.message).slice(0, 80) : 'no answer';

// Liveness, not health: is something listening and answering at this address? Any answer counts as up (even 401, 403,
// 404 or a redirect), except the gateway errors above. Redirects are not followed and the body is never read.
async function probe(url, { timeout = 4000 } = {}) {
  const t0 = Date.now();
  try {
    const code = await request(url, { timeout }, (res) => { res.destroy(); return res.statusCode; });
    const ms = Date.now() - t0;
    if (GATEWAY_DOWN.has(code)) return { state: 'down', code, reason: `gateway error ${code}`, ms };
    return { state: 'up', code, ms };
  } catch (e) {
    return { state: 'down', reason: reasonOf(e), ms: Date.now() - t0 };
  }
}

// GET with a few redirects and a byte limit; resolves { url, status, type, body } or rejects.
async function getBytes(url, { max = 512 * 1024, timeout = 6000, redirects = 3, accept } = {}) {
  let cur = url;
  for (let hop = 0; hop <= redirects; hop++) {
    const r = await request(cur, { timeout, accept }, (res) => new Promise((resolve, reject) => {
      const loc = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && loc) { res.destroy(); return resolve({ redirect: new URL(loc, cur).toString() }); }
      const chunks = []; let n = 0;
      res.on('data', (c) => { n += c.length; if (n > max) { res.destroy(); resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks).subarray(0, max), truncated: true }); } else chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), body: Buffer.concat(chunks) }));
      res.on('error', reject);
    }));
    if (r.redirect) { cur = r.redirect; continue; }
    return { url: cur, ...r };
  }
  throw new Error('too many redirects');
}

// ---- reading a page ----------------------------------------------------------------------------------------------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decode(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
    return ENT[e.toLowerCase()] !== undefined ? ENT[e.toLowerCase()] : m;
  });
}
function attrs(tag) {
  const out = {}, re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m; while ((m = re.exec(tag))) out[m[1].toLowerCase()] = decode(m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : m[5]);
  return out;
}
// text that is safe to put in a form: no markup, no control or invisible characters, within the limits (or '')
const HIDDEN_ALL = new RegExp(Rules.HIDDEN.source, 'g');
function clean(text, kind) {
  let v = decode(String(text || '')).replace(/<[^>]*>/g, ' ');
  v = v.replace(HIDDEN_ALL, ' ').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim();
  const max = Rules.LIMITS[kind];
  if (v.length > max) v = v.slice(0, max - 1).trimEnd() + '…';
  return (kind === 'title' ? Rules.title(v) : Rules.comment(v)) ? '' : v;
}
const GENERIC_TITLE = /^(log ?in|sign ?in|sign in|login|welcome|home|index|untitled|loading\.*|just a moment\.*|redirecting\.*|403 forbidden|401 unauthorized|404 not found|error|authentication required)$/i;
const LOGIN_PATH = /\/(log-?in|sign-?in|auth|oauth2?|sso|account\/login|session\/new)(\/|$|\?)/i;
// "Page - Site name": keep the segment that names the host, else the first one
function trimTitle(raw, host) {
  const parts = String(raw).split(/\s+[|–—·:]\s+|\s+-\s+|\s+::\s+/).map(x => x.trim()).filter(Boolean);
  if (parts.length < 2) return String(raw).trim();
  const label = String(host || '').toLowerCase().replace(/^www\./, '').split('.')[0];
  const named = label.length > 2 && parts.find(p => p.toLowerCase().includes(label));
  return named || parts[0];
}
function sizeOf(sizes, type, href) {
  let best = 0;
  for (const m of String(sizes || '').matchAll(/(\d+)\s*x\s*(\d+)/gi)) best = Math.max(best, Math.min(+m[1], +m[2]));
  if (!best && /any/i.test(String(sizes || ''))) best = 512;
  if (!best && (/svg/i.test(type || '') || /\.svg(\?|$)/i.test(href))) best = 512;
  return best;
}
function iconCandidates(html, base, manifest) {
  const out = [];
  const add = (href, sizes, type, source) => { try { const u = new URL(href, base).toString(); if (/^https?:/i.test(u)) out.push({ url: u, size: sizeOf(sizes, type, href), source }); } catch { /* bad href */ } };
  if (manifest && Array.isArray(manifest.icons)) for (const i of manifest.icons) if (i && typeof i.src === 'string') add(i.src, i.sizes, i.type, 'manifest');
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    const a = attrs(tag), rel = String(a.rel || '').toLowerCase().split(/\s+/);
    if (!a.href) continue;
    if (rel.includes('apple-touch-icon') || rel.includes('apple-touch-icon-precomposed')) add(a.href, a.sizes || '180x180', a.type, 'apple-touch-icon');
    else if (rel.includes('icon')) add(a.href, a.sizes, a.type, 'link icon');
  }
  add('/favicon.ico', '', 'image/x-icon', 'favicon.ico');
  // biggest first; ties keep the order found (manifest, apple-touch, link, favicon.ico)
  return out.map((c, i) => ({ ...c, i })).sort((a, b) => (b.size - a.size) || (a.i - b.i)).filter((c, i, all) => all.findIndex(x => x.url === c.url) === i);
}
function sniffImage(buf, type) {
  if (buf.length < 8) return null;
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.subarray(0, 3).toString() === 'GIF') return 'image/gif';
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return 'image/x-icon';
  if (/svg/i.test(type) || /^\s*(<\?xml|<svg)/i.test(buf.subarray(0, 300).toString('utf8'))) return /<svg[\s>]/i.test(buf.subarray(0, 4096).toString('utf8')) ? 'image/svg+xml' : null;
  return null;
}
function pngWidth(buf) { return buf.length > 24 ? buf.readUInt32BE(16) : 0; }

// One request for the page, then at most a few more for the manifest and the icon. Everything it finds is a suggestion.
async function fetchFromAddress(address) {
  const notes = [];
  const page = await getBytes(address, { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', max: 512 * 1024 });
  const html = page.body.toString('utf8');
  const host = new URL(page.url).hostname;
  let manifest = null;
  for (const tag of html.match(/<link\b[^>]*>/gi) || []) {
    const a = attrs(tag);
    if (/\bmanifest\b/i.test(a.rel || '') && a.href) {
      try { const m = await getBytes(new URL(a.href, page.url).toString(), { max: 128 * 1024, timeout: 4000, accept: 'application/manifest+json,application/json,*/*;q=0.5' }); manifest = JSON.parse(m.body.toString('utf8')); } catch { /* no usable manifest */ }
      break;
    }
  }
  const loginish = LOGIN_PATH.test(new URL(page.url).pathname + new URL(page.url).search);
  let title = '', comment = '';
  const rawTitle = (manifest && (manifest.name || manifest.short_name)) || ((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || '');
  if (rawTitle) {
    const t = clean(manifest && (manifest.name || manifest.short_name) ? rawTitle : trimTitle(decode(rawTitle).replace(/\s+/g, ' '), host), 'title');
    if (t && !GENERIC_TITLE.test(t) && !(loginish && !manifest)) title = t;
  }
  if (!title && loginish) notes.push('The address leads to a sign-in page, so no title was suggested.');
  let desc = manifest && manifest.description;
  if (!desc) for (const tag of html.match(/<meta\b[^>]*>/gi) || []) { const a = attrs(tag); if (/^(description|og:description)$/i.test(a.name || a.property || '') && a.content) { desc = a.content; break; } }
  if (desc && !loginish) comment = clean(desc, 'comment');
  // the first candidate that really is an image wins (biggest first)
  let icon = null;
  for (const c of iconCandidates(html, page.url, manifest).slice(0, 4)) {
    try {
      const r = await getBytes(c.url, { max: 1024 * 1024, timeout: 5000, accept: 'image/*,*/*;q=0.5' });
      if (r.status !== 200 || r.truncated) continue;
      const type = sniffImage(r.body, r.type);
      if (!type) continue;
      const size = type === 'image/png' ? pngWidth(r.body) || c.size : c.size;
      icon = { dataUrl: `data:${type};base64,${r.body.toString('base64')}`, type, size, source: c.source };
      break;
    } catch { /* try the next candidate */ }
  }
  if (!icon) notes.push('No usable icon was found at this address.');
  return { title, comment, icon, notes, finalUrl: page.url };
}

module.exports = { probe, fetchFromAddress, getBytes, GATEWAY_DOWN, iconCandidates, trimTitle, clean, attrs, sniffImage };
