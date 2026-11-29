// Browser test: drives the real page in Chromium against the real server and a mock DSM. Run: npm i --no-save playwright && node test/e2e.js
const { chromium } = require('playwright');
const http = require('node:http'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
const R = require('node:path').join(__dirname, '../recipe/spk/custom-shortcuts/src');
const { createApp } = require(R + '/server.js');
const SESS = { adm: { token: 'tok-adm', user: 'boss', is_admin: true }, usr: { token: 'tok-usr', user: 'pleb', is_admin: false } };
(async () => {
  const dsm = http.createServer((q, s) => { const m = /id=([^;]+)/.exec(q.headers.cookie || ''); const x = m && SESS[m[1]]; const ok = x && q.headers['x-syno-token'] === x.token;
    s.setHeader('Content-Type', 'application/json'); s.end(JSON.stringify({ data: { Session: ok ? { user: x.user, is_admin: x.is_admin } : { is_admin: false } } })); });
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
  assert.equal(await p.locator('.item .name').innerText(), 'Gitea');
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
  await p.click('#save'); await p.waitForFunction(() => document.querySelector('.item .name').textContent === 'Gitea Git');
  assert.equal(cfg()['.url'][id].title, 'Gitea Git');
  assert.deepEqual(pngSize(path.join(dir, `app/images/s${n}_72.png`)), [72, 72]);
  // validation message from the server is shown, dialog stays open
  await p.click('#add'); await p.fill('#fTitle', 'Bad'); await p.fill('#fUrl', 'https://ok.example/'); await p.evaluate(() => { document.getElementById('fUrl').type = 'text'; document.getElementById('fUrl').value = 'javascript:alert(1)'; });
  await p.click('#save'); await p.waitForSelector('#formError:not([hidden])');
  assert.match(await p.locator('#formError').innerText(), /valid http/);
  await p.click('#cancel');
  // export, delete, import back
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
  const exported = path.join(dir, 'export.json'); await dl.saveAs(exported);
  assert.equal(JSON.parse(fs.readFileSync(exported)).shortcuts.length, 1);
  await p.click('.item button:has-text("Delete")'); await p.waitForSelector('#empty:not([hidden])');
  assert.equal(cfg()['.url'], undefined);
  const [fc2] = await Promise.all([p.waitForEvent('filechooser'), p.click('#import')]);
  await fc2.setFiles(exported); await p.waitForSelector('.item .name');
  assert.equal(await p.locator('.item .name').innerText(), 'Gitea Git');
  // XSS-shaped title is shown as text
  await p.click('#add'); await p.fill('#fTitle', '<img src=x onerror=window.__x=1>'); await p.fill('#fUrl', 'https://a.example/'); await p.click('#save');
  await p.waitForFunction(() => document.querySelectorAll('.item').length === 2);
  assert.equal(await p.evaluate(() => window.__x), undefined);

  // --- non-administrator
  const u = await open('usr');
  await u.waitForSelector('#status:not([hidden])');
  assert.match(await u.locator('#status').innerText(), /Only DSM administrators.*pleb/);
  assert.equal(await u.locator('#add').isDisabled(), true);
  assert.equal(await u.locator('.item').count(), 0);
  // --- opened without a token (not from DSM)
  const c = await browser.newContext(); const q = await c.newPage(); await q.goto(URL);
  await q.waitForSelector('#status:not([hidden])'); assert.match(await q.locator('#status').innerText(), /Open Custom Shortcuts from the DSM main menu/);

  assert.deepEqual(problems.filter(x => !/status of 400/.test(x)), [], 'no console errors / CSP violations'); assert.equal(problems.filter(x => /status of 400/.test(x)).length, 1, 'exactly the one deliberate 400');
  console.log('E2E OK');
  await browser.close(); app.close(); dsm.close(); fs.rmSync(dir, { recursive: true, force: true });
})().catch(e => { console.error('E2E FAILED:', e.message); process.exit(1); });
