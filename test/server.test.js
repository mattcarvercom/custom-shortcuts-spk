'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp, ICON_SIZES } = require('../recipe/spk/custom-shortcuts/src/server.js');

const SRC = path.join(__dirname, '../recipe/spk/custom-shortcuts/src');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const icons = () => Object.fromEntries(ICON_SIZES.map(s => [String(s), PNG]));

// Mock DSM: like the real Initdata, it only reveals the user when cookie id AND X-SYNO-TOKEN both match a session.
// It also implements SYNO.Core.AppPriv.Rule set/delete (admin sessions only) and records the rules.
const SESSIONS = { adm: { token: 'tok-adm', user: 'boss', is_admin: true }, usr: { token: 'tok-usr', user: 'pleb', is_admin: false } };
function mockDsm(state) {
  return http.createServer((req, res) => {
    const sid = /id=([^;]+)/.exec(req.headers.cookie || '');
    const s = sid && SESSIONS[sid[1]];
    const ok = s && req.headers['x-syno-token'] === s.token;
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'POST') {
      const chunks = []; req.on('data', c => chunks.push(c));
      return req.on('end', () => {
        const form = new URLSearchParams(Buffer.concat(chunks).toString());
        state.calls.push({ api: form.get('api'), method: form.get('method'), as: ok ? s.user : null });
        if (ok && s.is_admin && form.get('method') === 'get' && form.get('api') === 'SYNO.Core.AppPriv.Rule') {
          const pre = `${form.get('entity_type')}/${form.get('entity_name')}/`;
          return res.end(JSON.stringify({ success: !state.failPriv, data: { rules: [...state.rules].filter(k => k.startsWith(pre)).map(k => ({ app_id: k.slice(pre.length), allow_ip: ['0.0.0.0'], deny_ip: [] })) } }));
        }
        if (!ok || !s.is_admin || state.failPriv || form.get('api') !== 'SYNO.Core.AppPriv.Rule') return res.end(JSON.stringify({ success: false, error: { code: 119 } }));
        for (const r of JSON.parse(form.get('rules'))) {
          const key = `${r.entity_type}/${r.entity_name}/${r.app_id}`;
          if (form.get('method') === 'set') { assert.deepEqual(r.allow_ip, ['0.0.0.0']); state.rules.add(key); } else state.rules.delete(key);
        }
        res.end(JSON.stringify({ success: true }));
      });
    }
    res.end(JSON.stringify({ success: true, data: { Session: ok ? { user: s.user, is_admin: s.is_admin } : { is_admin: false } } }));
  });
}

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
  const dsmState = { rules: new Set(), calls: [], failPriv: false };
  const dsm = mockDsm(dsmState); await new Promise(r => dsm.listen(0, '127.0.0.1', r));
  const ui = path.join(dir, 'app'); fs.mkdirSync(ui);
  const baseConfig = path.join(dir, 'base.json');
  fs.writeFileSync(baseConfig, fs.readFileSync(path.join(SRC, 'app/config')));
  const socket = path.join(dir, 's.sock');
  const app = createApp({ base: '/custom-shortcuts', db: path.join(dir, 'db.sqlite'), uiDir: ui, baseConfig, web: path.join(SRC, 'web'), socket,
    dsmUrl: `http://127.0.0.1:${dsm.address().port}` });
  app.regenerate();
  await new Promise(r => app.server.listen(socket, r));
  t.after(() => { app.close(); dsm.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = (method, p, { as = 'adm', body, headers = {}, raw } = {}) => new Promise((resolve, reject) => {
    const h = {};
    if (as) { h.Cookie = `id=${as}`; if (SESSIONS[as]) h['X-SYNO-TOKEN'] = SESSIONS[as].token; }
    Object.assign(h, headers);   // explicit headers win, so tests can drop or corrupt the token
    let payload;
    if (body !== undefined || raw !== undefined) { payload = raw ?? JSON.stringify(body); h['Content-Type'] = 'application/json'; h['Content-Length'] = Buffer.byteLength(payload); }
    const req = http.request({ socketPath: socket, path: '/custom-shortcuts' + p, method, headers: h }, (res) => {
      const c = []; res.on('data', d => c.push(d));
      res.on('end', () => { const text = Buffer.concat(c).toString(); let j; try { j = JSON.parse(text); } catch { /* not json */ } resolve({ status: res.statusCode, json: j, text, headers: res.headers }); });
    });
    req.on('error', reject); req.end(payload);
  });
  const config = () => JSON.parse(fs.readFileSync(path.join(ui, 'config'), 'utf8'));
  const images = () => fs.existsSync(path.join(ui, 'images')) ? fs.readdirSync(path.join(ui, 'images')).sort() : [];
  return { call, config, images, ui, dsm: dsmState };
}

test('serves the page publicly with a strict CSP; everything under /api needs DSM', async (t) => {
  const { call } = await setup(t);
  const page = await call('GET', '/', { as: null });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /script-src 'self'/);
  assert.equal((await call('GET', '/api/shortcuts', { as: null })).status, 401);
  assert.equal((await call('GET', '/nope', { as: null })).status, 404);
});

test('a cookie without the sync token (CSRF) or with a bogus session is rejected', async (t) => {
  const { call } = await setup(t);
  assert.equal((await call('GET', '/api/shortcuts', { as: 'adm', headers: { 'X-SYNO-TOKEN': '' } })).status, 401);
  assert.equal((await call('GET', '/api/shortcuts', { as: 'adm', headers: { 'X-SYNO-TOKEN': 'wrong' } })).status, 401);
  assert.equal((await call('GET', '/api/shortcuts', { as: 'bogus' })).status, 401);
});

test('a signed-in non-administrator can see who they are but cannot read or change anything', async (t) => {
  const { call, config } = await setup(t);
  assert.deepEqual((await call('GET', '/api/me', { as: 'usr' })).json, { user: 'pleb', isAdmin: false });
  for (const [m, p, body] of [['GET', '/api/shortcuts'], ['POST', '/api/shortcuts', { title: 'x', url: 'https://x.example/' }], ['DELETE', '/api/shortcuts/1'], ['GET', '/api/export']]) {
    assert.equal((await call(m, p, { as: 'usr', body })).status, 403, `${m} ${p}`);
  }
  assert.equal(config()['.url'], undefined);
});

test('administrator CRUD writes DSM config and icon files; delete cleans up', async (t) => {
  const { call, config, images } = await setup(t);
  assert.ok(config()['custom-shortcuts.js'], 'manager app entries are kept');
  const c = await call('POST', '/api/shortcuts', { body: { title: 'Gitea', comment: 'Git', url: 'https://gitea.example/', icons: icons() } });
  assert.equal(c.status, 201);
  const id = c.json.id;
  const e = config()['.url'][`SYNO.SDS.CustomShortcuts.S${id}`];
  assert.deepEqual({ t: e.title, ty: e.type, u: e.url, i: e.icon, a: e.allUsers }, { t: 'Gitea', ty: 'url', u: 'https://gitea.example/', i: `images/s${id}_{0}.png`, a: true });
  assert.deepEqual(images().filter(f => f.startsWith('s')), ICON_SIZES.map(s => `s${id}_${s}.png`).sort());
  const list = (await call('GET', '/api/shortcuts')).json;
  assert.equal(list.length, 1); assert.match(list[0].icon, /^data:image\/png;base64,/);
  // update without icons keeps them; with a new title it changes the config
  assert.equal((await call('PUT', `/api/shortcuts/${id}`, { body: { title: 'Gitea 2', url: 'https://g.example/' } })).status, 200);
  assert.equal(config()['.url'][`SYNO.SDS.CustomShortcuts.S${id}`].title, 'Gitea 2');
  assert.equal(images().filter(f => f.startsWith('s')).length, ICON_SIZES.length);
  assert.equal((await call('DELETE', `/api/shortcuts/${id}`)).status, 200);
  assert.equal(config()['.url'], undefined);
  assert.deepEqual(images().filter(f => f.startsWith('s')), []);
  assert.equal((await call('DELETE', `/api/shortcuts/${id}`)).status, 404);
});

test('shortcut without icons falls back to the package icon', async (t) => {
  const { call, config } = await setup(t);
  const { json } = await call('POST', '/api/shortcuts', { body: { title: 'Plain', url: 'http://nas.local:8080/x' } });
  assert.equal(config()['.url'][`SYNO.SDS.CustomShortcuts.S${json.id}`].icon, 'images/custom-shortcuts-{0}.png');
});

test('input validation', async (t) => {
  const { call, config } = await setup(t);
  const bad = [
    { title: '', url: 'https://a.example/' }, { title: 'x'.repeat(61), url: 'https://a.example/' },
    { title: 'a', url: 'javascript:alert(1)' }, { title: 'a', url: 'ftp://a.example/' }, { title: 'a', url: 'https://a b' },
    { title: 'a', url: 'https://a.example/', comment: 'd'.repeat(201) }, { title: 'a', url: 'https://a.example/', comment: 5 },
    { title: 'a', url: 'https://a.example/', icons: { 16: PNG } },
    { title: 'a', url: 'https://a.example/', icons: { ...icons(), 48: 'data:image/png;base64,AAAAAAAAAAAAAAAA' } },
    { title: 'a', url: 'https://a.example/', icons: { ...icons(), 48: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' } },
    'text', null, [],
  ];
  for (const body of bad) assert.equal((await call('POST', '/api/shortcuts', { body })).status, 400, JSON.stringify(body).slice(0, 80));
  assert.equal((await call('POST', '/api/shortcuts', { raw: '{nope' })).status, 400);
  assert.equal((await call('POST', '/api/shortcuts', { body: { title: 'a', url: 'https://a/' }, headers: {} , raw: 'x=1' })).status, 400);
  assert.equal(config()['.url'], undefined);
});

test('content type and size limits', async (t) => {
  const { call } = await setup(t);
  const r = await call('POST', '/api/shortcuts', { body: {}, headers: {} });
  assert.equal(r.status, 400);
  const big = await call('POST', '/api/shortcuts', { raw: JSON.stringify({ title: 'a', url: 'https://a.example/', pad: 'x'.repeat(3.2 * 1024 * 1024) }) }).catch(e => ({ status: e.code }));
  assert.ok([413, 'ECONNRESET', 'EPIPE'].includes(big.status), String(big.status));
});

test('XSS-shaped titles are stored as plain text and the config stays valid JSON', async (t) => {
  const { call, config } = await setup(t);
  const title = `Tom & "Jerry" 'q' \\ \${x} {{y}} %s`;   // awkward but harmless characters survive intact, JSON stays valid
  const { json } = await call('POST', '/api/shortcuts', { body: { title, url: 'https://a.example/?q=%221%22&x=%3Cy%3E' } });
  assert.equal(config()['.url'][`SYNO.SDS.CustomShortcuts.S${json.id}`].title, title);
  for (const t of ['<img src=x onerror=alert(1)>', 'a>b']) {
    assert.equal((await call('POST', '/api/shortcuts', { body: { title: t, url: 'https://a.example/' } })).status, 400, t);
  }
});

test('export then import round-trips, including icons', async (t) => {
  const { call, config } = await setup(t);
  await call('POST', '/api/shortcuts', { body: { title: 'B', url: 'https://b.example/', icons: icons() } });
  await call('POST', '/api/shortcuts', { body: { title: 'A', url: 'https://a.example/' } });
  const exp = (await call('GET', '/api/export')).json;
  assert.equal(exp.shortcuts.length, 2);
  for (const s of (await call('GET', '/api/shortcuts')).json) await call('DELETE', `/api/shortcuts/${s.id}`);
  assert.equal(config()['.url'], undefined);
  assert.equal((await call('POST', '/api/import', { body: exp })).json.imported, 2);
  const list = (await call('GET', '/api/shortcuts')).json;
  assert.deepEqual(list.map(s => s.title), ['A', 'B']);   // listed alphabetically, like DSM's menu
  assert.equal(list[1].icon !== null, true);
  assert.equal((await call('POST', '/api/import', { body: { format: 'other', shortcuts: [] } })).status, 400);
  assert.equal((await call('POST', '/api/import', { body: { format: 'custom-shortcuts', schemaVersion: 1, shortcuts: [{ title: '', url: 'x' }] } })).status, 400);
  assert.equal((await call('GET', '/api/shortcuts')).json.length, 2, 'a bad import changes nothing');
});

test('started under umask 000 (as the DSM service wrapper does), only the socket is world-accessible', async (t) => {
  const { spawn } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'app'));
  const socket = path.join(dir, 's.sock');
  const child = spawn('sh', ['-c', 'umask 000; exec "$0" "$@"', process.execPath, path.join(SRC, 'server.js'), '--socket', socket,
    '--db', path.join(dir, 'db.sqlite'), '--ui-dir', path.join(dir, 'app'), '--base-config', path.join(SRC, 'app/config'), '--web', path.join(SRC, 'web')]);
  t.after(() => child.kill());
  for (let i = 0; i < 100 && !fs.existsSync(socket); i++) await new Promise(r => setTimeout(r, 50));
  assert.ok(fs.existsSync(socket), 'server started');
  const mode = (f) => fs.statSync(f).mode & 0o777;
  assert.equal(mode(socket), 0o666);
  assert.equal(mode(path.join(dir, 'app/config')), 0o644);
  assert.equal(mode(path.join(dir, 'app/images')), 0o755);
  assert.equal(mode(path.join(dir, 'db.sqlite')) & 0o002, 0, 'database not world-writable');
});

const ADM = (id) => `group/administrators/SYNO.SDS.CustomShortcuts.S${id}`;
const EVR = (id) => `everyone/everyone/SYNO.SDS.CustomShortcuts.S${id}`;

test('DSM privilege rules follow each shortcut: administrators by default, everyone on request, swapped on edit, removed on delete', async (t) => {
  const { call, dsm } = await setup(t);
  const a = (await call('POST', '/api/shortcuts', { body: { title: 'A', url: 'https://a.example/' } })).json.id;
  const b = (await call('POST', '/api/shortcuts', { body: { title: 'B', url: 'https://b.example/', audience: 'everyone' } })).json.id;
  assert.deepEqual([...dsm.rules].sort(), [ADM(a), EVR(b)].sort());
  assert.equal((await call('GET', '/api/shortcuts')).json.find(s => s.id === b).audience, 'everyone');
  await call('PUT', `/api/shortcuts/${a}`, { body: { title: 'A', url: 'https://a.example/', audience: 'everyone' } });
  await call('PUT', `/api/shortcuts/${b}`, { body: { title: 'B', url: 'https://b.example/' } });          // audience omitted: kept
  assert.deepEqual([...dsm.rules].sort(), [EVR(a), EVR(b)].sort());
  await call('PUT', `/api/shortcuts/${b}`, { body: { title: 'B', url: 'https://b.example/', audience: 'admins' } });
  assert.deepEqual([...dsm.rules].sort(), [EVR(a), ADM(b)].sort());
  await call('DELETE', `/api/shortcuts/${a}`); await call('DELETE', `/api/shortcuts/${b}`);
  assert.deepEqual([...dsm.rules], []);
  assert.ok(dsm.calls.filter(c => c.api === 'SYNO.Core.AppPriv.Rule').every(c => c.as === 'boss'), 'rules are set with the administrator\'s own session');
});

test('a stale rule left by an earlier install is overwritten when an id is reused', async (t) => {
  const { call, dsm } = await setup(t);
  dsm.rules.add(EVR(1));                                                  // e.g. left behind after an uninstall
  assert.equal((await call('POST', '/api/shortcuts', { body: { title: 'A', url: 'https://a.example/' } })).json.id, 1);
  assert.deepEqual([...dsm.rules], [ADM(1)]);
});

test('sync restores missing rules; import sets them; non-admins cannot sync', async (t) => {
  const { call, dsm } = await setup(t);
  const id = (await call('POST', '/api/shortcuts', { body: { title: 'A', url: 'https://a.example/', audience: 'everyone' } })).json.id;
  dsm.rules.clear();
  assert.equal((await call('POST', '/api/sync')).json.synced, 1);
  assert.deepEqual([...dsm.rules], [EVR(id)]);
  const exp = (await call('GET', '/api/export')).json;
  assert.equal(exp.shortcuts[0].audience, 'everyone');
  await call('DELETE', `/api/shortcuts/${id}`);
  assert.equal((await call('POST', '/api/import', { body: exp })).json.imported, 1);
  assert.equal(dsm.rules.size, 1);
  const n = dsm.calls.length;
  assert.equal((await call('POST', '/api/sync', { as: 'usr' })).status, 403);
  assert.equal((await call('POST', '/api/sync', { as: null })).status, 401);
  assert.equal(dsm.calls.slice(n).filter(c => c.api === 'SYNO.Core.AppPriv.Rule').length, 0);
});

test('if DSM refuses the rule the shortcut is kept, the error is reported, and sync later fixes it', async (t) => {
  const { call, dsm } = await setup(t);
  dsm.failPriv = true;
  const r = await call('POST', '/api/shortcuts', { body: { title: 'A', url: 'https://a.example/' } });
  assert.equal(r.status, 502); assert.match(r.json.error, /DSM refused/);
  assert.equal((await call('GET', '/api/shortcuts')).json.length, 1);
  dsm.failPriv = false;
  assert.equal((await call('POST', '/api/sync')).status, 200);
  assert.equal(dsm.rules.size, 1);
});

test('audience is validated; an old database without the column is upgraded in place', async (t) => {
  const { call } = await setup(t);
  assert.equal((await call('POST', '/api/shortcuts', { body: { title: 'A', url: 'https://a.example/', audience: 'root' } })).status, 400);
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csold-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = new DatabaseSync(path.join(dir, 'db'));
  old.exec("CREATE TABLE shortcuts(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, descr TEXT NOT NULL DEFAULT '', url TEXT NOT NULL); INSERT INTO shortcuts(title,url) VALUES('Old','https://old.example/')");
  old.close();
  fs.mkdirSync(path.join(dir, 'app'));
  const app = createApp({ base: '/custom-shortcuts', db: path.join(dir, 'db'), uiDir: path.join(dir, 'app'), baseConfig: path.join(SRC, 'app/config'), web: path.join(SRC, 'web'), socket: '' });
  t.after(() => app.close());
  app.regenerate();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'app/config'), 'utf8'))['.url']['SYNO.SDS.CustomShortcuts.S1'].title, 'Old');
});

test('export carries a schema version; import rejects missing, invalid and newer versions with a clear message', async (t) => {
  const { call } = await setup(t);
  await call('POST', '/api/shortcuts', { body: { title: 'A', comment: 'note', url: 'https://a.example/' } });
  const exp = (await call('GET', '/api/export')).json;
  assert.equal(exp.schemaVersion, 1); assert.equal(exp.shortcuts[0].comment, 'note');
  const imp = (body) => call('POST', '/api/import', { body });
  assert.equal((await imp(exp)).status, 200);
  for (const bad of [undefined, 0, '1', 1.5]) {
    const r = await imp({ ...exp, schemaVersion: bad });
    assert.equal(r.status, 400); assert.match(r.json.error, /schemaVersion/);
  }
  const newer = await imp({ ...exp, schemaVersion: 2 });
  assert.equal(newer.status, 400); assert.match(newer.json.error, /schema 2.*up to 1/);
  assert.equal((await call('GET', '/api/shortcuts')).json.length, 2, 'rejected imports add nothing');
});

test('special characters: control, invisible, direction-changing and markup characters are refused everywhere', async (t) => {
  const { call } = await setup(t);
  const bad = (field, v) => ({ title: 'a', url: 'https://a.example/', [field]: v });
  const cases = [
    ['title', 'a\nb'], ['title', 'a\tb'], ['title', 'a\u0000b'], ['title', 'a\u202eb'], ['title', 'a\u200bb'], ['title', 'a\u2028b'], ['title', '   '],
    ['comment', 'x\r\ny'], ['comment', 'x\u202ay'], ['comment', '<script>x</script>'],
    ['url', 'https://a.example/\u202e'], ['url', 'https://a.example/\nx'], ['url', 'https://a.example/x y'],
    ['url', 'https://a.example/"onmouseover="x'], ['url', 'https://a.example/<b>'], ['url', 'https://a.example/\\evil'],
    ['url', 'https://user:pass@a.example/'], ['url', 'https://user@a.example/'], ['url', 'https:///nohost'], ['url', 'HTTP:\\\\a.example'],
    ['url', 'data:text/html,<script>1</script>'], ['url', 'vbscript:x'], ['url', ' javascript:alert(1)'],
  ];
  for (const [f, v] of cases) assert.equal((await call('POST', '/api/shortcuts', { body: bad(f, v) })).status, 400, `${f}: ${JSON.stringify(v)}`);
  const ok = await call('POST', '/api/shortcuts', { body: { title: 'R&D \u00e9\u00e8 \u65e5\u672c', url: 'HTTPS://Host.Example:8443/a/b?x=1&y=%20z#f', comment: "it's fine" } });
  assert.equal(ok.status, 201);
});

test('the browser rules (web/validate.js) are the ones the server enforces and report readable messages', () => {
  const Rules = require(path.join(SRC, 'web/validate.js'));
  assert.equal(Rules.title('Gitea'), ''); assert.match(Rules.title(''), /required/); assert.match(Rules.title('x'.repeat(61)), /too long \(61 of 60/);
  assert.match(Rules.url('example.com'), /http:\/\/ or https/); assert.match(Rules.url('https://u:p@h/'), /user name or password/);
  assert.equal(Rules.comment(''), ''); assert.match(Rules.comment('a\nb'), /line-break/);
});

test('only differing privilege rules are sent: re-syncing an up-to-date list makes no changes', async (t) => {
  const { call, dsm } = await setup(t);
  const id = (await call('POST', '/api/shortcuts', { body: { title: 'A', url: 'https://a.example/' } })).json.id;
  const writes = () => dsm.calls.filter(c => c.api === 'SYNO.Core.AppPriv.Rule' && c.method !== 'get').length;
  const before = writes();
  assert.equal((await call('POST', '/api/sync')).status, 200);
  assert.equal(writes(), before, 'nothing to change, nothing sent');
  dsm.rules.add(EVR(id));                                     // someone also granted everyone: only that is removed
  const n = writes(); await call('POST', '/api/sync');
  assert.deepEqual([...dsm.rules], [ADM(id)]); assert.equal(writes() - n, 1);
  dsm.rules.delete(ADM(id)); const m = writes(); await call('POST', '/api/sync');
  assert.deepEqual([...dsm.rules], [ADM(id)]); assert.equal(writes() - m, 1);
});
