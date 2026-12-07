// Browser test: drives the real page in Chromium against the real server and a mock DSM. Run: npm i --no-save playwright && node test/e2e.js
const { chromium } = require('playwright');
const http = require('node:http'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const R = require('node:path').join(__dirname, '../recipe/spk/custom-shortcuts/src');
const { createApp } = require(R + '/server.js');
const SESS = { adm: { token: 'tok-adm', user: 'boss', is_admin: true }, usr: { token: 'tok-usr', user: 'pleb', is_admin: false } };
const PROXY = [];
const DOCKER = [];
const importFrom = async (pg, file) => { await pg.click('#import'); const [fc] = await Promise.all([pg.waitForEvent('filechooser'), pg.click('#importFileBtn')]); await fc.setFiles(file); };
const until = async (f) => { for (let i = 0; i < 60 && !f(); i++) await new Promise(r => setTimeout(r, 100)); };
const nameOf = (pg) => pg.locator('.item .name').evaluate(e => [...e.childNodes].find(n => n.nodeType === 3).textContent);
(async () => {
  const dsm = http.createServer((q, s) => { const m = /id=([^;]+)/.exec(q.headers.cookie || ''); const x = m && SESS[m[1]]; const ok = x && q.headers['x-syno-token'] === x.token;
    s.setHeader('Content-Type', 'application/json');
    if (q.method === 'POST') { const ch = []; q.on('data', c => ch.push(c)); return q.on('end', () => { const f = new URLSearchParams(Buffer.concat(ch).toString());
      if (f.get('api') === 'SYNO.Docker.Container' && DOCKER.length) {
        if (f.get('method') === 'list') return s.end(JSON.stringify({ success: true, data: { containers: DOCKER.map(c => ({ name: c.name, image: c.image, status: 'running' })) } }));
        const c = DOCKER.find(x => x.name === f.get('name')); return s.end(JSON.stringify({ success: true, data: { profile: { port_bindings: c ? c.ports : [] } } }));
      }
      if (f.get('api') === 'SYNO.Core.AppPortal.ReverseProxy') return s.end(JSON.stringify({ success: true, data: { entries: PROXY } }));
      s.end(JSON.stringify({ success: true, data: { rules: [] } })); }); } s.end(JSON.stringify({ data: { Session: ok ? { user: x.user, is_admin: x.is_admin } : { is_admin: false } } })); });
  await new Promise(r => dsm.listen(0, '127.0.0.1', r));
  const PNGBUF = fs.readFileSync(R + '/custom-shortcuts.png');
  const site = http.createServer((q, r) => {
    if (q.url === '/') { r.writeHead(200, { 'Content-Type': 'text/html' }); return r.end('<title>Fetched App | Somewhere</title><meta name="description" content="Found by reading the page"><link rel="apple-touch-icon" href="/i.png" sizes="180x180">'); }
    if (q.url === '/i.png') { r.writeHead(200, { 'Content-Type': 'image/png' }); return r.end(PNGBUF); }
    if (q.url === '/dead') { r.writeHead(502); return r.end(); }
    r.writeHead(404); r.end();
  });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const SITE = `http://127.0.0.1:${site.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-')); fs.mkdirSync(path.join(dir, 'app'));
  const app = createApp({ base: '/custom-shortcuts', db: path.join(dir, 'db'), uiDir: path.join(dir, 'app'), baseConfig: R + '/app/config', web: R + '/web', socket: '', dsmUrl: 'http://127.0.0.1:' + dsm.address().port });
  app.regenerate();
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const port = app.server.address().port, URL = `http://127.0.0.1:${port}/custom-shortcuts/`;
  const cfg = () => JSON.parse(fs.readFileSync(path.join(dir, 'app/config'), 'utf8'));
  const browser = await chromium.launch();
  const problems = [];
  async function open(who) {
    const ctx = await browser.newContext({ acceptDownloads: true });
    await ctx.addCookies([{ name: 'id', value: who, url: URL }]);
    const page = await ctx.newPage();
    page.on('console', m => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
    page.on('pageerror', e => problems.push('pageerror: ' + e.message));
    page.on('dialog', d => { if (global.__decline) { global.__asked = d.message(); d.dismiss(); } else d.accept(); });
    await page.goto(URL + '#t=' + SESS[who].token);
    return page;
  }
  const pngSize = (f) => { const b = fs.readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

  // --- administrator flow
  let p = await open('adm');
  await p.waitForFunction(() => !document.getElementById('add').disabled);
  assert.equal(await p.locator('#empty').isVisible(), true, 'empty state');
  assert.equal(await p.locator('#deleteAll').count(), 0, 'Settings has no Delete all any more');
  assert.equal(await p.locator('#filter').isVisible(), false, 'no filter while there is nothing to filter');
  assert.equal(await p.locator('#selAll').isVisible(), false, 'no select all either');
  assert.equal((await p.locator('#empty h2').innerText()), 'No shortcuts yet');
  assert.deepEqual(await p.locator('#empty .emptyact b').allInnerTexts(), ['From Docker containers', 'From DSM reverse proxy', 'From a file', 'Add shortcut'], 'the ways to start, as buttons');
  assert.doesNotMatch(await p.innerText('#empty'), /\u2014/, 'no em dashes');
  const box = await p.locator('#empty').boundingBox(), kids = await p.locator('#empty > *').evaluateAll(n => [n[0].getBoundingClientRect().top, n[n.length - 1].getBoundingClientRect().bottom]);
  assert.ok(Math.abs((kids[0] + kids[1]) / 2 - (box.y + box.height / 2)) < 4, 'the block is centered in the window');
  await p.click('.emptyact:has-text("Add shortcut")'); await p.waitForSelector('#editor[open]'); await p.keyboard.press('Escape');
  assert.equal(p.url().includes('#t='), false, 'token removed from the address bar');
  await p.click('#add'); await p.fill('#fTitle', 'Gitea'); await p.fill('#fComment', 'Git hosting'); await p.fill('#fUrl', 'https://gitea.example/');
  await p.click('#save');                                   // no icon chosen -> letter tile
  await p.waitForSelector('.item .name');
  assert.equal(await nameOf(p), 'Gitea');
  assert.match(await p.locator('.item img').getAttribute('src'), /^data:image\/png;base64,/);
  let id = Object.keys(cfg()['.url'])[0]; const n = id.split('.S').pop();
  assert.deepEqual(pngSize(path.join(dir, `app/images/s${n}_256.png`)), [256, 256]);
  assert.deepEqual(pngSize(path.join(dir, `app/images/s${n}_16.png`)), [16, 16]);
  assert.equal(cfg()['.url'][id].url, 'https://gitea.example/');
  // edit: new title and an uploaded image
  await p.click('.item button[aria-label="Edit"]'); assert.equal(await p.inputValue('#fTitle'), 'Gitea');
  await p.fill('#fTitle', 'Gitea Git');
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.click('#pick')]);
  await chooser.setFiles(R + '/custom-shortcuts.png');
  await p.click('#save'); await p.waitForFunction(() => [...document.querySelector('.item .name').childNodes].find(n => n.nodeType === 3).textContent === 'Gitea Git');
  assert.equal(cfg()['.url'][id].title, 'Gitea Git');
  assert.deepEqual(pngSize(path.join(dir, `app/images/s${n}_72.png`)), [72, 72]);
  // live validation: errors show while typing, Save stays disabled until valid
  await p.click('#add'); await p.fill('#fTitle', 'Bad'); await p.fill('#fUrl', 'javascript:alert(1)');
  assert.match(await p.locator('#eUrl').innerText(), /http:\/\/ or https/); assert.equal(await p.isDisabled('#save'), true);
  await p.fill('#fUrl', 'https://ok.example/'); assert.equal(await p.isDisabled('#save'), false);
  await p.fill('#fTitle', 'x<y'); assert.match(await p.locator('#eTitle').innerText(), /cannot contain/); assert.equal(await p.isDisabled('#save'), true);
  // the tile letter: one visible character, or empty for the title's first letter
  await p.fill('#fUrl', 'https://ok.example/'); await p.fill('#fTitle', 'Bad'); await p.fill('#fLetter', 'ab');
  assert.match(await p.locator('#eLetter').innerText(), /single character/); assert.equal(await p.isDisabled('#save'), true);
  await p.fill('#fLetter', ''); assert.equal(await p.inputValue('#fLetter'), 'B', 'an empty letter box follows the title again');
  await p.fill('#fTitle', 'Zed'); assert.equal(await p.inputValue('#fLetter'), 'Z', 'the box shows the letter the tile will use');
  await p.fill('#fLetter', 'ab');
  await p.fill('#fLetter', 'Q'); assert.equal(await p.locator('#eLetter').isVisible(), false); assert.equal(await p.isDisabled('#save'), false);
  await p.fill('#fLetter', '<'); assert.match(await p.locator('#eLetter').innerText(), /visible/); await p.fill('#fLetter', '');
  await p.click('#cancel');
  // count and filter
  assert.equal(await p.locator('#count').innerText(), '1 shortcut total');
  await p.fill('#filter', 'zzz'); assert.equal(await p.locator('#nomatch').isVisible(), true);
  await p.fill('#filter', 'GITEA'); assert.equal(await p.locator('.item').count(), 1); await p.fill('#filter', '');
  // export, delete, import back
  const [dl] = await Promise.all([p.waitForEvent('download'), (async () => { await p.locator('.item input.pick').first().check(); await p.click('#selExport'); await p.click('#exportAsIs'); })()]);
  const exported = path.join(dir, 'export.json'); await dl.saveAs(exported);
  assert.equal(JSON.parse(fs.readFileSync(exported)).shortcuts.length, 1);
  await p.click('.item button[aria-label="Delete"]'); await p.waitForSelector('#empty:not([hidden])');
  assert.equal(await p.locator('#filter').isVisible(), false, 'the filter goes away again with the last shortcut');
  assert.equal(cfg()['.url'], undefined);
  await importFrom(p, exported);
  await p.waitForFunction(() => !document.getElementById('importGo').disabled);      // the preview says one new shortcut
  assert.match(await p.locator('#preview2').innerText(), /New \(1\)[\s\S]*Gitea Git/);
  await p.click('#importGo'); await p.waitForSelector('.item .name');
  assert.equal(await nameOf(p), 'Gitea Git');
  // importing the same file again changes nothing: the preview shows it as skipped and Import stays disabled
  await importFrom(p, exported); await p.waitForSelector('#preview2 li');
  assert.match(await p.locator('#preview2').innerText(), /Skipped \(1\)[\s\S]*already exists/); assert.equal(await p.isDisabled('#importGo'), true);
  await p.click('#importCancel');
  // bad files are refused with a message and nothing opens
  const notJson = path.join(dir, 'nope.json'); fs.writeFileSync(notJson, 'this is not json');
  await importFrom(p, notJson); await p.waitForFunction(() => /not valid JSON/.test(document.getElementById('status').innerText)); assert.equal(await p.locator('#importDlg[open]').count(), 0);
  const wrongFmt = path.join(dir, 'other.json'); fs.writeFileSync(wrongFmt, JSON.stringify({ hello: 'world' }));
  await importFrom(p, wrongFmt); await p.waitForFunction(() => /not a Custom Shortcuts file/.test(document.getElementById('status').innerText)); assert.equal(await p.locator('#importDlg[open]').count(), 0);
  // a file with one invalid entry is refused as a whole, with the reason, and nothing is imported
  const bad = path.join(dir, 'bad.json');
  fs.writeFileSync(bad, JSON.stringify({ format: 'custom-shortcuts', schemaVersion: 2, shortcuts: [{ title: 'Fine', url: 'https://fine.example/' }, { title: 'Bad one', url: 'ftp://x.example/' }] }));
  await importFrom(p, bad); await p.waitForFunction(() => /must start with http/.test(document.getElementById('importError').innerText));
  assert.equal(await p.isDisabled('#importGo'), true); await p.click('#importCancel'); assert.equal(await p.locator('.item').count(), 1);
  // an older (v1) file in "update existing" mode: one updated, one new
  const v1 = path.join(dir, 'v1.json');
  fs.writeFileSync(v1, JSON.stringify({ format: 'custom-shortcuts', schemaVersion: 1, shortcuts: [
    { title: 'Gitea Renamed', url: 'https://gitea.example/', comment: 'from file' }, { title: 'Brand New', url: 'https://new.example/' }] }));
  await importFrom(p, v1); await p.waitForFunction(() => /Brand New/.test(document.getElementById('preview2').innerText));
  assert.doesNotMatch(await p.locator('#preview2').innerText(), /Updated/, 'add-only mode does not touch existing ones');
  assert.match(await p.locator('#preview2').innerText(), /Skipped \(1\)[\s\S]*already exists/);
  await p.check('input[name=mode][value=upsert]');
  await p.waitForFunction(() => /Updated \(1\)/.test(document.getElementById('preview2').innerText));
  await p.click('#importGo'); await p.waitForFunction(() => document.querySelectorAll('.item').length === 2);
  assert.match(await p.locator('#status').innerText(), /1 added, 1 updated/);
  assert.equal(await p.evaluate(() => [...document.querySelectorAll('.item .name')].map(e => e.firstChild.textContent).sort().join('|')), 'Brand New|Gitea Renamed');
  assert.ok(Object.values(cfg()['.url']).some(v => v.title === 'Gitea Renamed'));
  // "replace everything" swaps the whole list for the file's contents (the confirmation is accepted by the page handler)
  await importFrom(p, exported); await p.check('input[name=mode][value=replace]');
  await p.waitForFunction(() => /current shortcuts are deleted first/.test(document.getElementById('preview2').innerText));
  await p.click('#importGo'); await p.waitForFunction(() => document.querySelectorAll('.item').length === 1);
  assert.equal(await nameOf(p), 'Gitea Git'); assert.equal(Object.keys(cfg()['.url']).length, 1);
  // hide / show: the row dims, the menu config loses it, the list keeps it
  await p.locator('.item input.pick').first().check(); await p.click('#selHide'); await p.waitForSelector('.item.hidden');
  assert.equal(cfg()['.url'], undefined); assert.equal(await p.locator('.item .badge:has-text("Hidden")').count(), 1);
  assert.match(await p.locator('#count').innerText(), /1 hidden/);
  await p.click('#selShow'); await p.waitForSelector('.item:not(.hidden)'); await p.uncheck('#selAll');
  assert.equal(Object.keys(cfg()['.url']).length, 1);
  // the buttons for the selection, in order; Delete asks first and can be declined
  await p.locator('.item input.pick').first().check();
  assert.deepEqual(await p.locator('#bulk > button, #bulk > .menuwrap > button').evaluateAll(b => b.map(x => x.id)), ['selShow', 'selHide', 'selDesktop', 'selDelete', 'selExport']);
  global.__decline = true;
  const before = await p.locator('.item').count(); await p.click('#selDelete'); await p.waitForTimeout(300); global.__decline = false;
  assert.match(global.__asked, /Delete this shortcut\?/); assert.equal(await p.locator('.item').count(), before, 'declined: nothing deleted');
  await p.uncheck('#selAll').catch(() => {}); await p.locator('.item input.pick:checked').first().uncheck().catch(() => {});
  // clone: the form opens with a copy (title + ' copy', same address selected for replacing), icons carried over
  await p.click('.item button[aria-label^="Clone"]'); await p.waitForFunction(() => document.getElementById('fTitle').value === 'Gitea Git copy'); assert.equal(await p.inputValue('#fTitle'), 'Gitea Git copy');
  assert.equal(await p.evaluate(() => document.activeElement.id), 'fUrl');
  assert.match(await p.locator('#wUrl').innerText(), /already uses this address/);
  await p.fill('#fUrl', 'https://clone.example/'); await p.click('#save');
  await p.waitForFunction(() => document.querySelectorAll('.item').length === 2);
  assert.equal(Object.keys(cfg()['.url']).length, 2);
  const clones = Object.entries(cfg()['.url']).filter(([, v]) => v.title === 'Gitea Git copy'); assert.equal(clones.length, 1);
  assert.match(clones[0][1].icon, /images\/s\d+_\{0\}\.png/, 'the clone has its own icons, not the fallback');
  // one shortcut exported on its own, without the host: the file carries a template for the importer
  assert.equal(await p.locator('#bulk').isVisible(), false, 'no bulk buttons until something is selected');
  await p.locator('.item', { hasText: 'Gitea Git copy' }).locator('input.pick').check();
  await p.waitForSelector('#bulk:not([hidden])'); assert.equal(await p.innerText('#selCount'), '1 selected');
  await p.locator('.item input.pick').first().check();
  assert.equal(await p.innerText('#selCount'), '2 selected'); assert.equal(await p.isChecked('#selAll'), true, 'everything is selected');
  const [dlSel] = await Promise.all([p.waitForEvent('download'), (async () => { await p.click('#selExport'); await p.click('#exportNoHost'); })()]);
  const selFile = path.join(dir, 'sel.json'); await dlSel.saveAs(selFile);
  const sel = JSON.parse(fs.readFileSync(selFile)); assert.equal(sel.shortcuts.length, 2); assert.ok(sel.shortcuts.every(s => s.url === undefined && s.urlTemplate === 'https://{host}/'));
  const [dlAs] = await Promise.all([p.waitForEvent('download'), (async () => { await p.click('#selExport'); await p.click('#exportAsIs'); })()]);
  const asFile = path.join(dir, 'as.json'); await dlAs.saveAs(asFile); assert.ok(JSON.parse(fs.readFileSync(asFile)).shortcuts.every(s => s.url && !s.urlTemplate));
  await p.uncheck('#selAll'); assert.equal(await p.locator('#bulk').isVisible(), false); assert.equal(await p.innerText('#selCount'), '');
  // a templated file asks for the host once, fills it in and previews before anything changes
  await importFrom(p, selFile); await p.waitForSelector('#hostRow:not([hidden])');
  assert.equal(await p.isDisabled('#importGo'), true); await p.fill('#importHost', 'nas.lan');
  await p.waitForFunction(() => /New \(1\)/.test(document.getElementById('preview2').innerText));
  await p.click('#importGo'); await p.waitForFunction(() => document.querySelectorAll('.item').length === 3);
  assert.ok(Object.values(cfg()['.url']).some(v => v.url === 'https://nas.lan/'));
  // clean up: delete the two extra shortcuts so the rest of the run starts from one
  for (const [i, needle] of [['copy'], ['nas.lan']].map((n, k) => [k, n[0]])) { await p.locator('.item', { hasText: needle }).first().locator('button[aria-label="Delete"]').click(); await p.waitForFunction((n) => document.querySelectorAll('.item').length === n, 2 - i); }
  // settings: the marker is only in the menu config, the global switch empties it, nothing is lost
  await p.click('#settings'); await p.check('#sMark');
  await until(() => (Object.values(cfg()['.url'] || {})[0] || {}).title === 'Gitea Git *');
  assert.equal(Object.values(cfg()['.url'])[0].title, 'Gitea Git *'); assert.equal(await nameOf(p), 'Gitea Git');
  await p.uncheck('#sMark'); await p.locator('label.switch:has(#sEnabled)').click();
  await p.waitForSelector('#offNote:not([hidden])'); assert.match(await p.innerText('#offNote'), /globally disabled/);
  await p.waitForFunction(() => document.getElementById('sEnabled').checked === false);
  await until(() => cfg()['.url'] === undefined);
  assert.equal(cfg()['.url'], undefined); assert.equal(await p.locator('.item').count(), 1);
  await p.locator('label.switch:has(#sEnabled)').click(); await p.waitForSelector('#offNote', { state: 'hidden' }); await p.click('#settingsClose'); await p.waitForFunction(() => document.getElementById('settingsDlg').open === false);
  assert.equal(Object.keys(cfg()['.url']).length, 1);
  // paste: an image on the clipboard becomes the icon; an empty clipboard says so
  await p.click('#add'); await p.fill('#fTitle', 'Pasted'); await p.fill('#fUrl', 'https://paste.example/');
  const PNGDATA = fs.readFileSync(R + '/custom-shortcuts.png').toString('base64');
  await p.evaluate((b64) => { const z = document.getElementById('pasteZone'); z.focus(); const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
    const dt = new DataTransfer(); dt.items.add(new File([bytes], 'x.png', { type: 'image/png' }));
    z.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, PNGDATA);
  await p.waitForFunction(() => document.getElementById('iconNote').textContent.length > 0);
  await p.evaluate(() => { const z = document.getElementById('pasteZone'); z.dispatchEvent(new ClipboardEvent('paste', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true })); });
  assert.match(await p.locator('#formError').innerText(), /clipboard has no image/);
  await p.click('#save'); await p.waitForFunction(() => document.querySelectorAll('.item').length === 2);
  const pasted = Object.entries(cfg()['.url']).find(([, v]) => v.title === 'Pasted'); assert.match(pasted[1].icon, /images\/s\d+_\{0\}\.png/);
  await p.locator('.item', { hasText: 'Pasted' }).locator('button[aria-label="Delete"]').click(); await p.waitForFunction(() => document.querySelectorAll('.item').length === 1);
  // markup-looking text is displayed literally (angle brackets are refused, entities must not be decoded)
  const lit = '&lt;b&gt;x&lt;/b&gt; &amp;';
  await p.click('#add'); await p.fill('#fTitle', lit); await p.fill('#fUrl', 'https://a.example/'); await p.click('#save');
  await p.waitForFunction(() => document.querySelectorAll('.item').length === 2);
  assert.equal(await p.evaluate(() => [...document.querySelectorAll('.item .name')].map(e => [...e.childNodes].find(n => n.nodeType === 3).textContent).includes('&lt;b&gt;x&lt;/b&gt; &amp;')), true);
  assert.equal(await p.locator('.item b').count(), 0);
  // fetch from address: suggestions appear in a preview; only ticked ones are applied; typed text is never overwritten by default
  await p.click('#add'); await p.fill('#fUrl', SITE + '/'); await p.fill('#fComment', 'my own note');
  await p.click('#fetchBtn'); await p.waitForSelector('#fetchBox:not([hidden])');
  assert.equal(await p.innerText('#sugTitle'), 'Fetched App'); assert.equal(await p.isChecked('#useTitle'), true);
  assert.equal(await p.isChecked('#useComment'), false, 'a comment that is already typed is not offered for overwriting by default');
  assert.equal(await p.isChecked('#useIcon'), true); assert.match(await p.innerText('#sugIconNote'), /apple-touch-icon/);
  assert.equal(await p.locator('#rowTitle').isVisible() && await p.locator('#rowComment').isVisible() && await p.locator('#rowIcon').isVisible(), true, 'everything that was found is offered');
  assert.equal(await p.inputValue('#fTitle'), '', 'nothing is applied until the administrator accepts');
  await p.click('#fetchApply'); assert.equal(await p.inputValue('#fTitle'), 'Fetched App'); assert.equal(await p.inputValue('#fComment'), 'my own note');
  await p.click('#save'); await p.waitForFunction(() => document.querySelectorAll('.item').length === 3);
  const fetched = Object.entries(cfg()['.url']).find(([, v]) => v.title === 'Fetched App'); assert.match(fetched[1].icon, /images\/s\d+_\{0\}\.png/);
  await p.click('#add'); await p.fill('#fUrl', 'http://127.0.0.1:1/'); await p.click('#fetchBtn');
  await p.waitForFunction(() => /could not read/.test(document.getElementById('fetchMsg').textContent)); await p.click('#cancel');
  // import from the reverse proxy: only rules without a shortcut are offered
  PROXY.push({ UUID: 'a', description: 'photos', frontend: { fqdn: 'photos.lan.test', port: 443, protocol: 1 }, backend: {} },
             { UUID: 'b', description: 'known', frontend: { fqdn: '127.0.0.1', port: Number(SITE.split(':').pop()), protocol: 0 }, backend: {} });
  await p.click('#import'); await p.click('#importProxyBtn'); await p.waitForSelector('#proxyList input');
  assert.match(await p.innerText('#proxyInfo'), /Reverse Proxy/, 'the dialog says where the rules live');
  assert.equal(await p.locator('#proxyList input').count(), 1, 'the rule that already has a shortcut is not offered');
  assert.equal(await p.evaluate(() => document.activeElement.id), 'proxyCancel', 'the help tip is not open when the dialog opens');
  await p.locator('label.switch:has(#proxyFetch)').click(); assert.equal(await p.isChecked('#proxyFetch'), false);
  await p.click('#proxyGo'); await p.waitForFunction(() => document.querySelectorAll('.item').length === 4);
  assert.ok(Object.values(cfg()['.url']).some(v => v.title === 'Photos' && v.url === 'https://photos.lan.test/'));
  for (const t of ['Photos', 'Fetched App']) { await p.locator('.item', { hasText: t }).first().locator('button[aria-label="Delete"]').click(); await p.waitForFunction((x) => ![...document.querySelectorAll('.item .name')].some(e => [...e.childNodes].find(n => n.nodeType === 3).textContent.includes(x)), t); }
  PROXY.length = 0;
  // --- Docker import: reverse proxy addresses come first, ports that are not web ports and added containers are hidden until asked for
  {
    const before = await p.locator('.item').count();
    await p.click('#import'); await p.click('#importDockerBtn');
    await p.waitForFunction(() => /Container Manager/.test(document.getElementById('dockerList').innerText));
    assert.match(await p.innerText('#dockerList'), /Container Manager is not installed or not running/, 'no Container Manager: said so');
    await p.evaluate(() => document.getElementById('dockerDlg').close());
    DOCKER.push({ name: 'gitea', image: 'gitea/gitea', ports: [{ container_port: 22, host_port: 2222, type: 'tcp' }, { container_port: 3000, host_port: 3000, type: 'tcp' }] },
      { name: 'wud', image: 'getwud/wud', ports: [{ container_port: 3000, host_port: 3005, type: 'tcp' }] },
      { name: 'old-app', image: 'x/old', ports: [{ container_port: 80, host_port: 8099, type: 'tcp' }] },
      { name: 'worker', image: 'x/worker', ports: [] });
    PROXY.push({ UUID: 'g', description: 'gitea', frontend: { fqdn: 'git.lan.test', port: 443, protocol: 1 }, backend: { fqdn: 'localhost', port: 3000 } },
      { UUID: 'o', description: 'old', frontend: { fqdn: 'old.lan.test', port: 443, protocol: 1 }, backend: { fqdn: 'localhost', port: 8099 } },
      { UUID: 'w', description: 'wud', frontend: { fqdn: 'wud.lan.test', port: 443, protocol: 1 }, backend: { fqdn: 'localhost', port: 3005 } });
    // a shortcut that is already there for old-app (remembered by container name)
    await p.evaluate(async (tok) => { await fetch('api/shortcuts', { method: 'POST', credentials: 'same-origin', headers: { 'X-SYNO-TOKEN': tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Old', url: 'http://elsewhere.lan:8099/', container: 'old-app' }) }); }, SESS.adm.token);
    await p.goto('about:blank'); await p.goto(URL + '#t=' + SESS.adm.token); await p.waitForFunction(() => !document.getElementById('add').disabled);
    await p.click('#import'); await p.click('#importDockerBtn'); await p.waitForSelector('#dockerList .dockerrow');
    assert.equal(await p.locator('#dockerList .dockerrow').count(), 2, 'one row per container that has a web address: gitea and wud (old-app has a shortcut, worker has no port)');
    const gitea = p.locator('#dockerList .dockerrow', { hasText: 'Gitea' });
    assert.equal(await gitea.count(), 1, 'a container with several ports is still one row');
    assert.deepEqual(await gitea.locator('.dockerports .port').allInnerTexts(), ['3000 → 3000', '2222 → 22'], 'the port the address uses comes first, then the rest');
    await gitea.locator('select').selectOption({ index: 1 });
    assert.deepEqual(await gitea.locator('.dockerports .port').allInnerTexts(), ['2222 → 22', '3000 → 3000'], 'the order follows the chosen address');
    await gitea.locator('select').selectOption({ index: 0 });
    assert.match(await gitea.locator('.dockerports .port.noweb').getAttribute('title'), /No web page answered on port 2222/, 'a struck-through port says why on hover');
    assert.equal(await gitea.locator('.dockerports .port:not(.noweb)').first().getAttribute('title'), null);
    assert.doesNotMatch(await p.innerText('#dockerList'), /Old App|Worker/);
    assert.match(await p.innerText('#dockerShowAddedText'), /\(1\)/, 'one container is already added');
    const opts = await gitea.locator('select option').allInnerTexts();
    assert.equal(opts[0], 'https://git.lan.test/', 'the reverse proxy address is the first choice, shown as a plain address');
    assert.match(opts[1], /^http:\/\/[^ ]+:2222\/$/, 'a port nothing answers on is last, as a plain address');
    await p.check('#dockerShowAdded'); assert.match(await p.innerText('#dockerList'), /Already added/);
    assert.equal(await p.locator('#dockerList .dockerrow input:not(:disabled)').count(), 2, 'an added container cannot be picked again');
    await p.check('#dockerShowAll'); assert.match(await p.innerText('#dockerList'), /Worker[\s\S]*no published port/);
    assert.equal(await p.locator('.dockerrow.quiet', { hasText: 'Worker' }).count(), 1, 'rows without a web page are muted');
    assert.equal(await p.locator('.dockerrow.quiet', { hasText: 'Gitea' }).count(), 0, 'web rows are not');
    await p.uncheck('#dockerShowAll'); await p.uncheck('#dockerShowAdded');
    assert.equal((await p.innerText('#dockerGo')).trim(), 'Add selected', 'no count while nothing is ticked');
    await p.locator('#dockerList .dockerrow input').first().check(); assert.equal((await p.innerText('#dockerGo')).trim(), 'Add selected (1)');
    await p.check('#dockerAll'); assert.equal((await p.innerText('#dockerGo')).trim(), 'Add selected (2)'); await p.click('#dockerGo');
    await p.waitForFunction((n) => document.querySelectorAll('.item').length === n, before + 3);
    const got = await p.evaluate(async (tok) => (await (await fetch('api/shortcuts', { credentials: 'same-origin', headers: { 'X-SYNO-TOKEN': tok } })).json()).map(x => [x.title, x.url, x.container]), SESS.adm.token);
    assert.ok(got.some(x => x[1] === 'https://git.lan.test/' && x[2] === 'gitea'), 'gitea got its reverse proxy address and remembers the container');
    assert.ok(got.some(x => x[1] === 'https://wud.lan.test/' && x[2] === 'wud'));
    await p.click('#import'); await p.click('#importDockerBtn'); await p.waitForFunction(() => /\(3\)/.test(document.getElementById('dockerShowAddedText').innerText));
    assert.match(await p.innerText('#dockerShowAddedText'), /\(3\)/, 'all three are added now'); await p.evaluate(() => document.getElementById('dockerDlg').close());
    for (const t of ['Gitea', 'Wud', 'Old']) { await p.locator('.item', { hasText: t }).first().locator('button[aria-label="Delete"]').click(); }
    await p.waitForFunction((n) => document.querySelectorAll('.item').length === n, before);
    DOCKER.length = 0; PROXY.length = 0;
  }
  const had = await p.locator('.item').count();
  // select all, then Delete: one request for all of them, and the cover (busy) is gone again afterwards
  await p.check('#selAll'); await p.click('#selDelete');
  await p.waitForSelector('#empty:not([hidden])'); assert.equal(await p.locator('#busy').isVisible(), false, 'the cover is gone'); assert.equal(cfg()['.url'], undefined); assert.ok(had > 0);
  assert.match(await p.innerText('#status'), /Deleted \d+ shortcuts?\./);
  for (const n of ['Gone', 'Gone two']) { await p.click('#add'); await p.fill('#fTitle', n); await p.fill('#fUrl', 'https://' + n.replace(' ', '') + '.example/'); await p.click('#save'); await p.waitForFunction((k) => document.querySelectorAll('.item').length === k, n === 'Gone' ? 1 : 2); }
  await p.check('#selAll'); await p.click('#selDelete'); await p.waitForSelector('#empty:not([hidden])'); assert.equal(cfg()['.url'], undefined);
  // put something back so the window checks below still have shortcuts to work with
  for (const n of ['Again', 'Again two']) { await p.click('#add'); await p.fill('#fTitle', n); await p.fill('#fUrl', 'https://' + n.replace(' ', '') + '.example/'); await p.click('#save'); await p.waitForFunction((k) => [...document.querySelectorAll('.item .name')].some(e => e.textContent.startsWith(k)), n); }
  // --- inside the DSM window: changes only raise a notice; Update menu asks the desktop code to restart the package once
  {
    const ctx = await browser.newContext(); await ctx.addCookies([{ name: 'id', value: 'adm', url: URL }]);
    const host = await ctx.newPage(); host.on('dialog', d => d.accept());
    await host.route('**/host.html', r => r.fulfill({ contentType: 'text/html', body: `<iframe id="f" src="/custom-shortcuts/#t=${SESS.adm.token}" style="width:900px;height:700px"></iframe>
<script>window.asked = 0; window.pend = null; addEventListener('message', e => { if (e.data && e.data.type === 'custom-shortcuts:pending') window.pend = e.data.pending;
 if (e.data && e.data.type === 'custom-shortcuts:apply') { window.asked++; setTimeout(() => document.getElementById('f').contentWindow.postMessage({ type: 'custom-shortcuts:applied', ok: window.okAnswer !== false }, location.origin), 300); } });</script>` }));
    await host.goto(`http://127.0.0.1:${port}/host.html`);
    const f = host.frameLocator('#f');
    await f.locator('#add').waitFor(); await host.waitForFunction(() => !window.frames[0].document.getElementById('add').disabled);
    // the server was never restarted, so every shortcut that exists now is still new to the menu: the status bar says so
    await f.locator('#pending').waitFor();
    const count = await f.locator('.item').count();
    await f.locator('#pendingText').filter({ hasText: `${count} change${count === 1 ? '' : 's'} not in the DSM menu yet` }).waitFor();
    // a faithful dirty tracker: hiding a shortcut the menu never showed removes one change, showing it again brings it back
    await f.locator('.item input.pick').first().check(); await f.locator('#selHide').click();
    await f.locator('#pendingText').filter({ hasText: `${count - 1} change${count - 1 === 1 ? '' : 's'} not in` }).waitFor();
    await f.locator('#selShow').click();
    await f.locator('#pendingText').filter({ hasText: `${count} change${count === 1 ? '' : 's'} not in` }).waitFor();
    assert.equal(await host.evaluate(() => window.asked), 0, 'saving never restarts the package');
    assert.equal(await host.evaluate(() => window.pend), count, 'the DSM window is told how many changes are pending');
    await f.locator('#applyMenu').click();
    await f.locator('#status').waitFor({ state: 'hidden' }); assert.equal(await f.locator('#status').isVisible(), false, 'no message after a successful update: the cleared notice is the confirmation');
    assert.equal(await host.evaluate(() => window.asked), 1, 'one restart for the whole batch');
    await host.evaluate(() => { window.okAnswer = false; });
    await f.locator('#applyMenu').click();
    await f.locator('#status.error').filter({ hasText: 'Could not update the menu automatically' }).waitFor();
    await ctx.close();
  }
  // --- opening the DSM window when DSM's own web server cannot reach the package: a friendly page instead of DSM's error page
  {
    const APP = path.join(__dirname, '..', 'recipe', 'spk', 'custom-shortcuts', 'src', 'app');
    const ctx = await browser.newContext(); await ctx.addCookies([{ name: 'id', value: 'adm', url: URL }]);
    const host = await ctx.newPage(); let probe = 404;
    await ctx.route('**/webman/3rdparty/custom-shortcuts/*', (r) => {
      const f = new globalThis.URL(r.request().url()).pathname.split('/').pop(), types = { js: 'text/javascript', css: 'text/css', html: 'text/html' };
      try { r.fulfill({ contentType: types[f.split('.').pop()] || 'text/plain', body: fs.readFileSync(path.join(APP, f)) }); } catch { r.fulfill({ status: 404, body: 'Sorry' }); }
    });
    await ctx.route('**/custom-shortcuts/api/me', (r) => probe ? r.fulfill({ status: probe, contentType: 'text/html', body: 'Sorry, the page you are looking for is not found.' }) : r.continue());
    await host.route('**/host2.html', (r) => r.fulfill({ contentType: 'text/html', body: `<iframe id="f" src="about:blank" style="width:900px;height:700px"></iframe>
<script>window.SYNO = { SDS: { AppLaunch(n, p) { window.parent.launched = [n, p]; } } }; window.Ext = { define() {} }; window._S = () => '${SESS.adm.token}';</script><script src="/webman/3rdparty/custom-shortcuts/custom-shortcuts.js"></script>
<script>CustomShortcutsOpenPage(document.getElementById('f'), '${SESS.adm.token}');</script>` }));
    const f = host.frameLocator('#f');
    await host.goto(`http://127.0.0.1:${port}/host2.html`);
    await f.locator('h1').filter({ hasText: "Custom Shortcuts can’t open" }).waitFor();
    await f.locator('.route').waitFor(); assert.equal(await f.locator('.down').isVisible(), false);
    assert.match(await f.locator('.route').innerText(), /Access Control Profile/); assert.match(await f.locator('#code').innerText(), /HTTP 404/);
    // the page can open DSM's Login Portal > Applications settings for the user (through the desktop, as inside DSM)
    await f.locator('#openCp').click();
    assert.deepEqual(await host.evaluate(() => window.launched), ['SYNO.SDS.AdminCenter.Application', { fn: 'SYNO.SDS.AdminCenter.Login.Main', tab: 'applications' }]);
    // fixing it, then "Try again", opens the real page (the token travels in the fragment)
    probe = 0; await f.locator('#retry').click();
    await f.locator('#add').waitFor(); await host.waitForFunction(() => !window.frames[0].document.getElementById('add').disabled);
    // service down (502): different advice
    probe = 502; await host.goto(`http://127.0.0.1:${port}/host2.html`);
    await f.locator('.down').waitFor(); assert.equal(await f.locator('.route').isVisible(), false); assert.match(await f.locator('.down').innerText(), /running/);
    await f.locator('#retry').click(); await f.locator('#again').filter({ hasText: 'Still not reachable' }).waitFor();
    // healthy: straight to the page
    probe = 0; await host.goto(`http://127.0.0.1:${port}/host2.html`);
    await f.locator('#add').waitFor(); assert.equal(await host.evaluate(() => window.frames[0].location.pathname), '/custom-shortcuts/');
    await ctx.close();
  }
  // --- non-administrator
  const u = await open('usr');
  await u.waitForSelector('#status:not([hidden])');
  assert.match(await u.locator('#status').innerText(), /Only DSM administrators.*pleb/);
  assert.equal(await u.locator('#add').isDisabled(), true);
  assert.equal(await u.locator('.item').count(), 0);
  // --- opened without a token (not from DSM)
  const c = await browser.newContext(); const q = await c.newPage(); await q.goto(URL);
  await q.waitForSelector('#status:not([hidden])'); assert.match(await q.locator('#status').innerText(), /Open Custom Shortcuts from the DSM main menu/);

  // --- the window follows the DSM language the desktop passes (l=fre / l=rus); an unknown one shows English
  {
    const fr = await browser.newContext(); await fr.addCookies([{ name: 'id', value: 'adm', url: URL }]); const f = await fr.newPage();
    f.on('pageerror', e => problems.push('pageerror: ' + e.message)); f.on('console', m => { if (m.type() === 'error') problems.push('console: ' + m.text()); });
    await f.goto(URL + '#t=' + SESS.adm.token + '&l=fre');
    await f.waitForFunction(() => !document.getElementById('add').disabled);
    assert.equal((await f.locator('#add').innerText()).trim(), 'Ajouter un raccourci', 'buttons are French');
    assert.equal(await f.locator('html').getAttribute('lang'), 'fr');
    assert.match(await f.locator('#empty').innerText(), /Aucun raccourci/);
    assert.equal(await f.locator('#filter').getAttribute('placeholder'), 'Filtrer par titre, adresse ou commentaire');
    await f.click('#add'); await f.fill('#fUrl', 'example.com'); await f.locator('#fUrl').blur();
    assert.match(await f.locator('#eUrl').innerText(), /doit commencer par http/, 'the validation message is French');
    assert.equal((await f.locator('#editorTitle').innerText()).trim(), 'Ajouter un raccourci');
    for (const [code, add] of [['rus', 'Добавить ярлык'], ['xyz', 'Add shortcut'], ['', 'Add shortcut']]) {
      const g = await fr.newPage(); await g.goto(URL + '#t=' + SESS.adm.token + (code ? '&l=' + code : ''));
      await g.waitForFunction(() => !document.getElementById('add').disabled);
      assert.equal((await g.locator('#add').innerText()).trim(), add, 'language ' + (code || '(none)'));
      await g.close();
    }
    await fr.close();
  }

  assert.deepEqual(problems.filter(x => !/status of (400|502)/.test(x)), [], 'no console errors / CSP violations (the form never sends an invalid request)');
  console.log('E2E OK');
  await browser.close(); app.close(); dsm.close(); site.close(); fs.rmSync(dir, { recursive: true, force: true });
})().catch(e => { console.error('E2E FAILED:', e.message, e.stack.split('\n').filter(l => l.includes('e2e.js')).join(' | ')); process.exit(1); });
