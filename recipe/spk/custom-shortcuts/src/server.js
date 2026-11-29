#!/usr/bin/env node
'use strict';
// Custom Shortcuts backend: keeps the shortcut list in SQLite and writes DSM's app config + icons from it.
// Zero dependencies (node:sqlite needs Node >= 22.13). Listens on a unix socket that DSM's nginx proxies.
// Every /api call is checked against DSM itself: the browser's session cookie + sync token must belong to an
// administrator, otherwise nothing is read or written.

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ICON_SIZES = [16, 24, 32, 48, 64, 72, 256];
const PREFIX = 'SYNO.SDS.CustomShortcuts.S';
const MANAGER_ICON = 'images/custom-shortcuts-{0}.png';
const MAX_BODY = 3 * 1024 * 1024;
const MAX_ICON = 400 * 1024;
const Rules = require('./web/validate.js');   // the same rules the form applies while typing
const MAX_SHORTCUTS = 500;
// Version of the export/import file layout. Bump it when the layout changes and keep reading every older number.
const SCHEMA_VERSION = 1;
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const STATIC = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'],
                 '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/validate.js': ['validate.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] };

function parseArgs(argv) {
  const o = { base: '/custom-shortcuts', dsmJson: '/usr/syno/etc/www/DSM.json' };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) throw new Error(`unexpected argument ${k}`);
    const name = k.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    o[name] = argv[++i];
  }
  for (const req of ['socket', 'db', 'uiDir', 'baseConfig', 'web']) if (!o[req]) throw new Error(`--${req.replace(/[A-Z]/g, c => '-' + c.toLowerCase())} is required`);
  return o;
}

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

function createApp(opts) {
  const db = new DatabaseSync(opts.db);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS shortcuts(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, descr TEXT NOT NULL DEFAULT '', url TEXT NOT NULL, audience TEXT NOT NULL DEFAULT 'admins');
    CREATE TABLE IF NOT EXISTS icons(shortcut_id INTEGER NOT NULL REFERENCES shortcuts(id) ON DELETE CASCADE, size INTEGER NOT NULL, png BLOB NOT NULL, PRIMARY KEY(shortcut_id,size));`);
  if (!db.prepare('PRAGMA table_info(shortcuts)').all().some(c => c.name === 'audience')) {   // database from before audiences existed
    db.exec("ALTER TABLE shortcuts ADD COLUMN audience TEXT NOT NULL DEFAULT 'admins'");
  }
  const q = {
    list: db.prepare('SELECT id,title,descr,url,audience FROM shortcuts ORDER BY title COLLATE NOCASE,id'),
    one: db.prepare('SELECT id,title,descr,url,audience FROM shortcuts WHERE id=?'),
    count: db.prepare('SELECT COUNT(*) n FROM shortcuts'),
    ins: db.prepare('INSERT INTO shortcuts(title,descr,url,audience) VALUES(?,?,?,?)'),
    upd: db.prepare('UPDATE shortcuts SET title=?,descr=?,url=?,audience=? WHERE id=?'),
    del: db.prepare('DELETE FROM shortcuts WHERE id=?'),
    icons: db.prepare('SELECT size,png FROM icons WHERE shortcut_id=?'),
    icon: db.prepare('SELECT png FROM icons WHERE shortcut_id=? AND size=?'),
    putIcon: db.prepare('INSERT OR REPLACE INTO icons(shortcut_id,size,png) VALUES(?,?,?)'),
    delIcons: db.prepare('DELETE FROM icons WHERE shortcut_id=?'),
  };
  const tx = (fn) => { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };

  // ---- DSM config + icon files ------------------------------------------------------------------------------
  function writeAtomic(file, data) {
    const tmp = `${file}.tmp${process.pid}`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  }
  function regenerate() {
    const base = JSON.parse(fs.readFileSync(opts.baseConfig, 'utf8'));
    const imagesDir = path.join(opts.uiDir, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });
    const urls = {}, wanted = new Set();
    for (const r of q.list.all()) {
      const have = new Map(q.icons.all(r.id).map(i => [i.size, i.png]));
      let icon = MANAGER_ICON;
      if (ICON_SIZES.every(s => have.has(s))) {
        for (const s of ICON_SIZES) { const n = `s${r.id}_${s}.png`; wanted.add(n); writeAtomic(path.join(imagesDir, n), have.get(s)); }
        icon = `images/s${r.id}_{0}.png`;
      }
      urls[PREFIX + r.id] = { title: r.title, desc: r.title, type: 'url', url: r.url, icon, allUsers: true, grantPrivilege: 'all', advanceGrantPrivilege: true };
    }
    for (const f of fs.readdirSync(imagesDir)) if (/^s\d+_\d+\.png$/.test(f) && !wanted.has(f)) fs.rmSync(path.join(imagesDir, f), { force: true });
    const cfg = Object.keys(urls).length ? { ...base, '.url': urls } : base;
    writeAtomic(path.join(opts.uiDir, 'config'), JSON.stringify(cfg, null, 2) + '\n');
  }

  // ---- validation -------------------------------------------------------------------------------------------
  function decodeIcons(icons) {
    if (icons === undefined || icons === null) return null;
    if (typeof icons !== 'object' || Array.isArray(icons)) throw new HttpError(400, 'icons must be an object of size -> PNG data URL');
    const out = new Map();
    for (const s of ICON_SIZES) {
      const v = icons[String(s)];
      const m = typeof v === 'string' && /^data:image\/png;base64,([A-Za-z0-9+/]+=*)$/.exec(v);
      if (!m) throw new HttpError(400, `icon ${s} must be a PNG data URL (all sizes ${ICON_SIZES.join(', ')} are required)`);
      const png = Buffer.from(m[1], 'base64');
      if (png.length > MAX_ICON) throw new HttpError(400, `icon ${s} is too large`);
      if (png.length < 8 || !png.subarray(0, 8).equals(PNG_SIG)) throw new HttpError(400, `icon ${s} is not a PNG`);
      out.set(s, png);
    }
    return out;
  }
  function parseShortcut(b) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'JSON object expected');
    const bad = Rules.title(b.title) || Rules.url(b.url) || Rules.comment(b.comment);
    if (bad) throw new HttpError(400, bad);
    const title = b.title.trim(), url = b.url.trim(), comment = typeof b.comment === 'string' ? b.comment.trim() : '';
    if (b.audience !== undefined && b.audience !== 'admins' && b.audience !== 'everyone') throw new HttpError(400, 'audience must be admins or everyone');
    return { title, comment: comment.trim(), url, audience: b.audience, icons: decodeIcons(b.icons) };
  }
  const storeIcons = (id, icons) => { q.delIcons.run(id); for (const [s, png] of icons) q.putIcon.run(id, s, png); };
  const dataUrl = (png) => 'data:image/png;base64,' + Buffer.from(png).toString('base64');
  function view(r) {
    const p = q.icon.get(r.id, 48);
    return { id: r.id, title: r.title, comment: r.descr, url: r.url, audience: r.audience, icon: p ? dataUrl(p.png) : null };
  }
  function create(sc) {
    if (q.count.get().n >= MAX_SHORTCUTS) throw new HttpError(400, `at most ${MAX_SHORTCUTS} shortcuts`);
    const id = Number(q.ins.run(sc.title, sc.comment, sc.url, sc.audience || 'admins').lastInsertRowid);
    if (sc.icons) storeIcons(id, sc.icons);
    return id;
  }

  // ---- DSM session check ------------------------------------------------------------------------------------
  const cache = new Map();
  function dsmTargets() {
    if (opts.dsmUrl) return [new URL(opts.dsmUrl)];
    let ports = { http: 5000, https: 5001 };
    try { const j = JSON.parse(fs.readFileSync(opts.dsmJson, 'utf8')); ports = { http: j.port || 5000, https: (j.ssl && j.ssl.port) || 5001 }; } catch { /* defaults */ }
    return [new URL(`https://127.0.0.1:${ports.https}`), new URL(`http://127.0.0.1:${ports.http}`)];
  }
  function dsmGet(target, headers) {
    return new Promise((resolve, reject) => {
      const mod = target.protocol === 'https:' ? https : http;
      const req = mod.request(new URL('/webapi/entry.cgi?api=SYNO.Core.Desktop.Initdata&method=get&version=1', target),
        { headers, rejectUnauthorized: false, timeout: 8000 }, (res) => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
        });
      req.on('timeout', () => req.destroy(new Error('DSM timeout')));
      req.on('error', reject);
      req.end();
    });
  }
  async function session(req) {
    const sid = /(?:^|;\s*)id=([A-Za-z0-9_\-+/=.]+)/.exec(req.headers.cookie || '');
    const token = String(req.headers['x-syno-token'] || '');
    if (!sid || !token || token.length > 200) return null;
    const key = crypto.createHash('sha256').update(sid[1] + '\0' + token).digest('hex');
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    let value = null, reached = false;
    for (const t of dsmTargets()) {
      try {
        const r = await dsmGet(t, { Cookie: `id=${sid[1]}`, 'X-SYNO-TOKEN': token });
        const s = r && r.data && r.data.Session;
        if (s && s.user) value = { user: String(s.user), isAdmin: s.is_admin === true, sid: sid[1], token };
        reached = true; break;
      } catch { /* try the next port */ }
    }
    if (!reached) throw new HttpError(503, 'DSM did not answer the session check');
    if (cache.size > 200) cache.clear();
    cache.set(key, { value, until: Date.now() + 5000 });
    return value;
  }

  // ---- who may launch each shortcut -------------------------------------------------------------------------------
  // DSM hides an app until a privilege rule allows it. For packages DSM creates those rules at install time, but
  // shortcuts are added later, so the backend asks DSM (as the administrator who is making the change) to set them.
  const appId = (id) => PREFIX + id;
  const ENTITY = { admins: { entity_type: 'group', entity_name: 'administrators' }, everyone: { entity_type: 'everyone', entity_name: 'everyone' } };
  function dsmPost(creds, params) {
    return new Promise((resolve, reject) => {
      const body = new URLSearchParams(params).toString();
      const attempt = (targets) => {
        const t = targets.shift();
        if (!t) return reject(new HttpError(503, 'DSM did not answer'));
        const mod = t.protocol === 'https:' ? https : http;
        const r = mod.request(new URL('/webapi/entry.cgi', t), { method: 'POST', rejectUnauthorized: false, timeout: 15000,
          headers: { Cookie: `id=${creds.sid}`, 'X-SYNO-TOKEN': creds.token, 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
          const chunks = [];
          res.on('data', c => chunks.push(c));
          res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(502, 'unreadable answer from DSM')); } });
        });
        r.on('timeout', () => r.destroy(new Error('timeout')));
        r.on('error', () => attempt(targets));
        r.end(body);
      };
      attempt(dsmTargets());
    });
  }
  async function ruleCall(creds, method, rules) {
    if (!rules.length) return;
    const r = await dsmPost(creds, { api: 'SYNO.Core.AppPriv.Rule', method, version: '1', rules: JSON.stringify(rules) });
    if (!r || r.success !== true) throw new HttpError(502, `DSM refused to ${method} app privileges (${r && r.error ? 'error ' + r.error.code : 'no answer'})`);
  }
  // Which of our shortcuts currently have a rule for this entity (DSM logs every set/delete it is sent, even a no-op, so
  // only the differences are sent: opening the window must not fill Log Center).
  async function currentRules(creds, entity) {
    const r = await dsmPost(creds, { api: 'SYNO.Core.AppPriv.Rule', method: 'get', version: '1', entity_type: entity.entity_type, entity_name: entity.entity_name });
    if (!r || r.success !== true || !r.data || !Array.isArray(r.data.rules)) throw new HttpError(502, 'DSM refused to read app privileges');
    return new Set(r.data.rules.filter(x => x && Array.isArray(x.allow_ip) && x.allow_ip.includes('0.0.0.0')).map(x => x.app_id));
  }
  // grant: [{id, audience}] end up with exactly one rule (the other is removed); gone: [id] lose both
  async function applyPrivileges(creds, grant, gone = []) {
    const have = { admins: await currentRules(creds, ENTITY.admins), everyone: await currentRules(creds, ENTITY.everyone) };
    const del = [], set = [];
    for (const g of grant) {
      const other = g.audience === 'everyone' ? 'admins' : 'everyone';
      if (have[other].has(appId(g.id))) del.push({ ...ENTITY[other], app_id: appId(g.id) });
      if (!have[g.audience].has(appId(g.id))) set.push({ ...ENTITY[g.audience], app_id: appId(g.id), allow_ip: ['0.0.0.0'] });
    }
    for (const id of gone) for (const [k, e] of Object.entries(ENTITY)) if (have[k].has(appId(id))) del.push({ ...e, app_id: appId(id) });
    await ruleCall(creds, 'delete', del);
    await ruleCall(creds, 'set', set);
  }
  const grantsFor = (ids) => ids.map(id => ({ id, audience: q.one.get(id).audience }));

  // ---- HTTP -------------------------------------------------------------------------------------------------
  const json = (res, status, body) => {
    const data = JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  };
  function readBody(req) {
    return new Promise((resolve, reject) => {
      if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) return reject(new HttpError(415, 'Content-Type must be application/json'));
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(new HttpError(413, 'request too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')); } catch { reject(new HttpError(400, 'invalid JSON')); } });
      req.on('error', reject);
    });
  }
  function serveStatic(res, file, type) {
    let data;
    try { data = fs.readFileSync(path.join(opts.web, file)); } catch { throw new HttpError(404, 'not found'); }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'" });
    res.end(data);
  }
  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    let p = url.pathname;
    if (opts.base && (p === opts.base || p.startsWith(opts.base + '/'))) p = p.slice(opts.base.length) || '/';
    else throw new HttpError(404, 'not found');
    if (!p.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method not allowed');
      const s = STATIC[p];
      if (!s) throw new HttpError(404, 'not found');
      return serveStatic(res, s[0], s[1]);
    }
    const sess = await session(req);
    if (!sess) throw new HttpError(401, 'not signed in to DSM');
    if (p === '/api/me' && req.method === 'GET') return json(res, 200, { user: sess.user, isAdmin: sess.isAdmin });
    if (!sess.isAdmin) throw new HttpError(403, 'DSM administrator required');

    if (p === '/api/shortcuts' && req.method === 'GET') return json(res, 200, q.list.all().map(view));
    if (p === '/api/shortcuts' && req.method === 'POST') {
      const sc = parseShortcut(await readBody(req));
      const id = tx(() => create(sc)); regenerate();
      await applyPrivileges(sess, grantsFor([id]));
      return json(res, 201, { id });
    }
    const m = /^\/api\/shortcuts\/(\d{1,9})$/.exec(p);
    if (m) {
      const id = Number(m[1]);
      if (!q.one.get(id)) throw new HttpError(404, 'no such shortcut');
      if (req.method === 'PUT') {
        const sc = parseShortcut(await readBody(req));
        const cur = q.one.get(id);
        tx(() => { q.upd.run(sc.title, sc.comment, sc.url, sc.audience || cur.audience, id); if (sc.icons) storeIcons(id, sc.icons); }); regenerate();
        await applyPrivileges(sess, grantsFor([id]));
        return json(res, 200, { id });
      }
      if (req.method === 'DELETE') { tx(() => q.del.run(id)); regenerate(); await applyPrivileges(sess, [], [id]); return json(res, 200, { id }); }
    }
    if (p === '/api/export' && req.method === 'GET') {
      const out = q.list.all().map(r => {
        const icons = {}; for (const i of q.icons.all(r.id)) icons[String(i.size)] = dataUrl(i.png);
        return { title: r.title, comment: r.descr, url: r.url, audience: r.audience, icons: Object.keys(icons).length === ICON_SIZES.length ? icons : undefined };
      });
      return json(res, 200, { format: 'custom-shortcuts', schemaVersion: SCHEMA_VERSION, shortcuts: out });
    }
    if (p === '/api/import' && req.method === 'POST') {
      const b = await readBody(req);
      if (!b || b.format !== 'custom-shortcuts' || !Array.isArray(b.shortcuts)) throw new HttpError(400, 'not a Custom Shortcuts export');
      if (!Number.isInteger(b.schemaVersion) || b.schemaVersion < 1) throw new HttpError(400, 'export file has no valid schemaVersion');
      if (b.schemaVersion > SCHEMA_VERSION) throw new HttpError(400, `export file uses schema ${b.schemaVersion}; this version understands up to ${SCHEMA_VERSION}. Update Custom Shortcuts and try again`);
      const list = b.shortcuts.map(parseShortcut);
      if (q.count.get().n + list.length > MAX_SHORTCUTS) throw new HttpError(400, `at most ${MAX_SHORTCUTS} shortcuts`);
      const ids = tx(() => list.map(sc => create(sc))); regenerate();
      await applyPrivileges(sess, grantsFor(ids));
      return json(res, 200, { imported: list.length });
    }
    if (p === '/api/sync' && req.method === 'POST') {   // re-apply every rule: heals shortcuts whose rule was lost
      const ids = q.list.all().map(r => r.id);
      await applyPrivileges(sess, grantsFor(ids));
      return json(res, 200, { synced: ids.length });
    }
    throw new HttpError(404, 'not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent) return res.destroy();
      if (e instanceof HttpError) return json(res, e.status, { error: e.message });
      console.error('error:', e && e.stack || e);
      json(res, 500, { error: 'internal error' });
    });
  });
  return { server, regenerate, close: () => { server.close(); db.close(); } };
}

if (require.main === module) {
  // The service wrapper runs with umask 000 so nginx can reach the socket; only the socket should be that open.
  process.umask(0o022);
  const opts = parseArgs(process.argv.slice(2));
  const app = createApp(opts);
  app.regenerate();
  fs.rmSync(opts.socket, { force: true });
  app.server.listen(opts.socket, () => {
    fs.chmodSync(opts.socket, 0o666); // nginx runs as another user; the API still needs a DSM administrator session
    console.log(`listening on ${opts.socket}`);
  });
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { app.close(); process.exit(0); });
}

module.exports = { createApp, parseArgs, ICON_SIZES };
