// Browser test: drives the real page in Chromium against the real server and a mock DSM. Run: npm i --no-save playwright && node test/e2e.js
const { chromium } = require('playwright');
const http = require('node:http'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const R = require('node:path').join(__dirname, '../recipe/spk/custom-shortcuts/src');
const { createApp } = require(R + '/server.js');
const SESS = { adm: { token: 'tok-adm', user: 'boss', is_admin: true }, usr: { token: 'tok-usr', user: 'pleb', is_admin: false } };
const nameOf = (pg) => pg.locator('.item .name').evaluate(e => e.firstChild.textContent);
(async () => {
  const dsm = http.createServer((q, s) => { const m = /id=([^;]+)/.exec(q.headers.cookie || ''); const x = m && SESS[m[1]]; const ok = x && q.headers['x-syno-token'] === x.token;
    s.setHeader('Content-Type', 'application/json'); if (q.method === 'POST') { q.resume(); return s.end(JSON.stringify({ success: true, data: { rules: [] } })); } s.end(JSON.stringify({ data: { Session: ok ? { user: x.user, is_admin: x.is_admin } : { is_admin: false } } })); });
  await new Promise(r => dsm.listen(0, '127.0.0.1', r));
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
  await p.click('#save'); await p.waitForFunction(() => document.querySelector('.item .name').firstChild.textContent === 'Gitea Git');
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
  await fc2.setFiles(exported); await p.waitForSelector('.item .name');
  assert.equal(await nameOf(p), 'Gitea Git');
  // markup-looking text is displayed literally (angle brackets are refused, entities must not be decoded)
  const lit = '&lt;b&gt;x&lt;/b&gt; &amp;';
  await p.click('#add'); await p.fill('#fTitle', lit); await p.fill('#fUrl', 'https://a.example/'); await p.click('#save');
  await p.waitForFunction(() => document.querySelectorAll('.item').length === 2);
  assert.equal(await p.evaluate(() => [...document.querySelectorAll('.item .name')].map(e => e.firstChild.textContent).includes('&lt;b&gt;x&lt;/b&gt; &amp;')), true);
  assert.equal(await p.locator('.item b').count(), 0);
  // --- inside the DSM window: a save asks the desktop code to restart the package and waits for its answer
  {
    const ctx = await browser.newContext(); await ctx.addCookies([{ name: 'id', value: 'adm', url: URL }]);
    const host = await ctx.newPage(); host.on('dialog', d => d.accept());
    await host.route('**/host.html', r => r.fulfill({ contentType: 'text/html', body: `<iframe id="f" src="/custom-shortcuts/#t=${SESS.adm.token}" style="width:900px;height:700px"></iframe>
<script>window.asked = 0; addEventListener('message', e => { if (e.data && e.data.type === 'custom-shortcuts:apply') { window.asked++; setTimeout(() => document.getElementById('f').contentWindow.postMessage({ type: 'custom-shortcuts:applied', ok: window.okAnswer !== false }, location.origin), 300); } });</script>` }));
    await host.goto(`http://127.0.0.1:${port}/host.html`);
    const f = host.frameLocator('#f');
    await f.locator('#add').waitFor(); await host.waitForFunction(() => !window.frames[0].document.getElementById('add').disabled);
    await f.locator('.item button:has-text("Delete")').first().click();
    await f.locator('#status').filter({ hasText: 'Updating the DSM menu' }).waitFor();
    assert.equal(await f.locator('#add').isDisabled(), true, 'controls locked while the menu is refreshed');
    await f.locator('#status').filter({ hasText: 'Reload the DSM page' }).waitFor();
    assert.equal(await host.evaluate(() => window.asked), 1);
    await host.evaluate(() => { window.okAnswer = false; });
    await f.locator('.item button:has-text("Delete")').first().click();
    await f.locator('#status.error').filter({ hasText: 'could not be refreshed automatically' }).waitFor();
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

  assert.deepEqual(problems, [], 'no console errors / CSP violations (the form never sends an invalid request)');
  console.log('E2E OK');
  await browser.close(); app.close(); dsm.close(); fs.rmSync(dir, { recursive: true, force: true });
})().catch(e => { console.error('E2E FAILED:', e.message, e.stack.split('\n').filter(l => l.includes('e2e.js')).join(' | ')); process.exit(1); });
