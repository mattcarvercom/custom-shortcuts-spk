// Browser test: drives the real page in Chromium against the real server and a mock DSM. Run: npm i --no-save playwright && node test/e2e.js
const { chromium } = require('playwright');
const http = require('node:http'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const R = require('node:path').join(__dirname, '../recipe/spk/custom-shortcuts/src');
const { createApp } = require(R + '/server.js');
const SESS = { adm: { token: 'tok-adm', user: 'boss', is_admin: true }, usr: { token: 'tok-usr', user: 'pleb', is_admin: false } };
const PROXY = [];
const nameOf = (pg) => pg.locator('.item .name').evaluate(e => [...e.childNodes].find(n => n.nodeType === 3).textContent);
(async () => {
  const dsm = http.createServer((q, s) => { const m = /id=([^;]+)/.exec(q.headers.cookie || ''); const x = m && SESS[m[1]]; const ok = x && q.headers['x-syno-token'] === x.token;
    s.setHeader('Content-Type', 'application/json');
    if (q.method === 'POST') { const ch = []; q.on('data', c => ch.push(c)); return q.on('end', () => { const f = new URLSearchParams(Buffer.concat(ch).toString());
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
    page.on('dialog', d => d.accept());
    await page.goto(URL + '#t=' + SESS[who].token);
    return page;
  }
  const pngSize = (f) => { const b = fs.readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };

  // --- administrator flow
  let p = await open('adm');
  await p.waitForFunction(() => !document.getElementById('add').disabled);
  assert.equal(await p.locator('#empty').isVisible(), true, 'empty state');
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
  await p.click('.item button:has-text("Edit")'); assert.equal(await p.inputValue('#fTitle'), 'Gitea');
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
  await p.click('#cancel');
  // count and filter
  assert.equal(await p.locator('#count').innerText(), '1 shortcut');
  await p.fill('#filter', 'zzz'); assert.equal(await p.locator('#nomatch').isVisible(), true);
  await p.fill('#filter', 'GITEA'); assert.equal(await p.locator('.item').count(), 1); await p.fill('#filter', '');
  // export, delete, import back
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
  const exported = path.join(dir, 'export.json'); await dl.saveAs(exported);
  assert.equal(JSON.parse(fs.readFileSync(exported)).shortcuts.length, 1);
  await p.click('.item button:has-text("Delete")'); await p.waitForSelector('#empty:not([hidden])');
  assert.equal(cfg()['.url'], undefined);
  const [fc2] = await Promise.all([p.waitForEvent('filechooser'), p.click('#import')]);
  await fc2.setFiles(exported);
  await p.waitForFunction(() => !document.getElementById('importGo').disabled);      // the preview says one new shortcut
  assert.match(await p.locator('#preview2').innerText(), /New \(1\)[\s\S]*Gitea Git/);
  await p.click('#importGo'); await p.waitForSelector('.item .name');
  assert.equal(await nameOf(p), 'Gitea Git');
  // importing the same file again changes nothing: the preview shows it as skipped and Import stays disabled
  const [fc3] = await Promise.all([p.waitForEvent('filechooser'), p.click('#import')]);
  await fc3.setFiles(exported); await p.waitForSelector('#preview2 li');
  assert.match(await p.locator('#preview2').innerText(), /Skipped \(1\)[\s\S]*already exists/); assert.equal(await p.isDisabled('#importGo'), true);
  await p.click('#importCancel');
  // hide / show: the row dims, the menu config loses it, the list keeps it
  await p.click('.item button:has-text("Hide")'); await p.waitForSelector('.item.hidden');
  assert.equal(cfg()['.url'], undefined); assert.equal(await p.locator('.item .badge:has-text("Hidden")').count(), 1);
  await p.click('.item button:has-text("Show")'); await p.waitForSelector('.item:not(.hidden)');
  assert.equal(Object.keys(cfg()['.url']).length, 1);
  // clone: the form opens with a copy (title + ' copy', same address selected for replacing), icons carried over
  await p.click('.item button:has-text("Clone")'); await p.waitForFunction(() => document.getElementById('fTitle').value === 'Gitea Git copy'); assert.equal(await p.inputValue('#fTitle'), 'Gitea Git copy');
  assert.equal(await p.evaluate(() => document.activeElement.id), 'fUrl');
  assert.match(await p.locator('#wUrl').innerText(), /already uses this address/);
  await p.fill('#fUrl', 'https://clone.example/'); await p.click('#save');
  await p.waitForFunction(() => document.querySelectorAll('.item').length === 2);
  assert.equal(Object.keys(cfg()['.url']).length, 2);
  const clones = Object.entries(cfg()['.url']).filter(([, v]) => v.title === 'Gitea Git copy'); assert.equal(clones.length, 1);
  assert.match(clones[0][1].icon, /images\/s\d+_\{0\}\.png/, 'the clone has its own icons, not the fallback');
  // one shortcut exported on its own, without the host: the file carries a template for the importer
  await p.locator('.item', { hasText: 'Gitea Git copy' }).locator('input.pick').check();
  await p.check('#selNoHost');
  const [dlSel] = await Promise.all([p.waitForEvent('download'), p.click('#selExport')]);
  const selFile = path.join(dir, 'sel.json'); await dlSel.saveAs(selFile);
  const sel = JSON.parse(fs.readFileSync(selFile)); assert.equal(sel.shortcuts.length, 1); assert.equal(sel.shortcuts[0].url, undefined); assert.equal(sel.shortcuts[0].urlTemplate, 'https://{host}/');
  await p.click('#selClear');
  // a templated file asks for the host once, fills it in and previews before anything changes
  const [fc4] = await Promise.all([p.waitForEvent('filechooser'), p.click('#import')]);
  await fc4.setFiles(selFile); await p.waitForSelector('#hostRow:not([hidden])');
  assert.equal(await p.isDisabled('#importGo'), true); await p.fill('#importHost', 'nas.lan');
  await p.waitForFunction(() => /New \(1\)/.test(document.getElementById('preview2').innerText));
  await p.click('#importGo'); await p.waitForFunction(() => document.querySelectorAll('.item').length === 3);
  assert.ok(Object.values(cfg()['.url']).some(v => v.url === 'https://nas.lan/'));
  // clean up: delete the two extra shortcuts so the rest of the run starts from one
  for (let i = 0; i < 2; i++) { await p.locator('.item', { hasText: /copy/ }).first().locator('button:has-text("Delete")').click(); await p.waitForFunction((n) => document.querySelectorAll('.item').length === n, 2 - i); }
  // settings: the marker is only in the menu config, the global switch empties it, nothing is lost
  await p.click('#settings'); await p.check('#sMark');
  await p.waitForFunction(() => /Setting saved/.test(document.getElementById('status').innerText));
  assert.equal(Object.values(cfg()['.url'])[0].title, 'Gitea Git *'); assert.equal(await nameOf(p), 'Gitea Git');
  await p.uncheck('#sMark'); await p.uncheck('#sEnabled');
  await p.waitForFunction(() => document.getElementById('sEnabled').checked === false);
  await p.waitForFunction(() => /Setting saved/.test(document.getElementById('status').innerText));
  assert.equal(cfg()['.url'], undefined); assert.equal(await p.locator('.item').count(), 1);
  await p.check('#sEnabled'); await p.click('#settingsClose'); await p.waitForFunction(() => document.getElementById('settingsDlg').open === false);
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
  await p.locator('.item', { hasText: 'Pasted' }).locator('button:has-text("Delete")').click(); await p.waitForFunction(() => document.querySelectorAll('.item').length === 1);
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
  assert.equal(await p.inputValue('#fTitle'), '', 'nothing is applied until the administrator accepts');
  await p.click('#fetchApply'); assert.equal(await p.inputValue('#fTitle'), 'Fetched App'); assert.equal(await p.inputValue('#fComment'), 'my own note');
  await p.click('#save'); await p.waitForFunction(() => document.querySelectorAll('.item').length === 3);
  const fetched = Object.entries(cfg()['.url']).find(([, v]) => v.title === 'Fetched App'); assert.match(fetched[1].icon, /images\/s\d+_\{0\}\.png/);
  await p.click('#add'); await p.fill('#fUrl', 'http://127.0.0.1:1/'); await p.click('#fetchBtn');
  await p.waitForFunction(() => /could not read/.test(document.getElementById('fetchMsg').textContent)); await p.click('#cancel');
  // liveness: dots, Check now, and the two settings
  await p.click('#checkNow'); await p.waitForFunction(() => /not answering|answered/.test(document.getElementById('status').textContent));
  assert.equal(await p.locator('.dot.up').count(), 1, 'the fetched site answers (404 counts as up)'); assert.equal(await p.locator('.dot.down').count(), 2, 'gitea.example and a.example do not exist');
  assert.match(await p.locator('.dot.down').first().getAttribute('title'), /Not answering/);
  await p.click('#settings'); await p.check('#sMonitor'); await p.waitForFunction(() => /Setting saved/.test(document.getElementById('status').innerText));
  await p.check('#sAutohide'); await p.waitForFunction(() => document.getElementById('sAutohide').checked); await p.click('#settingsClose');
  assert.equal((await (await fetch(`${URL}api/status`, { headers: { Cookie: 'id=adm', 'X-SYNO-TOKEN': SESS.adm.token } })).json()).monitor, true);
  await p.click('#settings'); await p.uncheck('#sAutohide'); await p.uncheck('#sMonitor'); await p.waitForFunction(() => !document.getElementById('sMonitor').checked); await p.click('#settingsClose');
  // reverse proxy: rules without a shortcut are offered; the inverse marker and filter appear
  PROXY.push({ UUID: 'a', description: 'photos', frontend: { fqdn: 'photos.lan.test', port: 443, protocol: 1 }, backend: {} },
             { UUID: 'b', description: 'known', frontend: { fqdn: '127.0.0.1', port: Number(SITE.split(':').pop()), protocol: 0 }, backend: {} });
  await p.click('#proxy'); await p.waitForSelector('#proxyList input');
  assert.equal(await p.locator('#proxyList input').count(), 1, 'the rule that already has a shortcut is not offered');
  await p.uncheck('#proxyFetch'); await p.click('#proxyGo'); await p.waitForFunction(() => document.querySelectorAll('.item').length === 4);
  assert.ok(Object.values(cfg()['.url']).some(v => v.title === 'Photos' && v.url === 'https://photos.lan.test/'));
  assert.equal(await p.locator('.badge:has-text("Not behind the DSM proxy")').count(), 2, 'two of the four have no proxy rule; the matching ones are not flagged');
  await p.check('#proxyFilter'); assert.equal(await p.locator('.item').count(), 2); await p.uncheck('#proxyFilter');
  for (const t of ['Photos', 'Fetched App']) { await p.locator('.item', { hasText: t }).first().locator('button:has-text("Delete")').click(); await p.waitForFunction((x) => ![...document.querySelectorAll('.item .name')].some(e => [...e.childNodes].find(n => n.nodeType === 3).textContent.includes(x)), t); }
  PROXY.length = 0;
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
    // everything done so far in this run is still pending (the server was never restarted): the notice shows it
    await f.locator('#pending').waitFor();
    const n0 = Number((await f.locator('#pendingText').innerText()).match(/^(\d+)/)[1]); assert.ok(n0 > 5, 'earlier changes are counted');
    await f.locator('.item button:has-text("Hide")').first().click();
    await f.locator('#pendingText').filter({ hasText: `${n0 + 1} changes are saved but not in the DSM menu yet` }).waitFor();
    await f.locator('.item button:has-text("Show")').first().click();
    await f.locator('#pendingText').filter({ hasText: `${n0 + 2} changes are saved` }).waitFor();
    assert.equal(await host.evaluate(() => window.asked), 0, 'saving never restarts the package');
    assert.equal(await host.evaluate(() => window.pend), n0 + 2, 'the DSM window is told how many changes are pending');
    await f.locator('#applyMenu').click();
    await f.locator('#status').filter({ hasText: 'Reload the DSM page' }).waitFor();
    assert.equal(await host.evaluate(() => window.asked), 1, 'one restart for the whole batch');
    await host.evaluate(() => { window.okAnswer = false; });
    await f.locator('#applyMenu').click();
    await f.locator('#status.error').filter({ hasText: 'could not be updated automatically' }).waitFor();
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

  assert.deepEqual(problems.filter(x => !/status of 502/.test(x)), [], 'no console errors / CSP violations (the form never sends an invalid request)');
  console.log('E2E OK');
  await browser.close(); app.close(); dsm.close(); site.close(); fs.rmSync(dir, { recursive: true, force: true });
})().catch(e => { console.error('E2E FAILED:', e.message, e.stack.split('\n').filter(l => l.includes('e2e.js')).join(' | ')); process.exit(1); });
