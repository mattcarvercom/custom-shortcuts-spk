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
        if (ok && s.is_admin && form.get('api') === 'SYNO.Core.AppPortal.ReverseProxy' && form.get('method') === 'list') {
          return res.end(JSON.stringify({ success: !state.failProxy, data: { entries: state.proxy || [] } }));
        }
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

async function setup(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-'));
  const dsmState = { rules: new Set(), calls: [], failPriv: false };
  const dsm = mockDsm(dsmState); await new Promise(r => dsm.listen(0, '127.0.0.1', r));
  const ui = path.join(dir, 'app'); fs.mkdirSync(ui);
  const baseConfig = path.join(dir, 'base.json');
  fs.writeFileSync(baseConfig, fs.readFileSync(path.join(SRC, 'app/config')));
  const socket = path.join(dir, 's.sock');
  const app = createApp({ base: '/custom-shortcuts', db: path.join(dir, 'db.sqlite'), uiDir: ui, baseConfig, web: path.join(SRC, 'web'), socket,
    dsmUrl: `http://127.0.0.1:${dsm.address().port}`, ...extra });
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
  return { call, config, images, ui, dsm: dsmState, app };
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
  assert.equal(exp.schemaVersion, 2); assert.equal(exp.shortcuts[0].comment, 'note');
  const imp = (body) => call('POST', '/api/import', { body });
  assert.equal((await imp(exp)).status, 200);
  assert.equal((await imp({ ...exp, schemaVersion: 1, shortcuts: [{ title: 'Old file', url: 'https://old.example/' }] })).status, 200, 'files from schema 1 are still read');
  for (const bad of [undefined, 0, '1', 1.5]) {
    const r = await imp({ ...exp, schemaVersion: bad });
    assert.equal(r.status, 400); assert.match(r.json.error, /schemaVersion/);
  }
  const newer = await imp({ ...exp, schemaVersion: 3 });
  assert.equal(newer.status, 400); assert.match(newer.json.error, /schema 3.*up to 2/);
  assert.equal((await call('GET', '/api/shortcuts')).json.length, 2, 'the same file adds nothing again; rejected imports add nothing');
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

// ---- hide / show, global switch, marker, batching ------------------------------------------------------------------
const add = async (call, title, url, extra = {}) => (await call('POST', '/api/shortcuts', { body: { title, url, ...extra } })).json.id;
const menuIds = (config) => Object.keys(config()['.url'] || {}).map(k => Number(k.split('.S').pop())).sort((a, b) => a - b);

test('hiding a shortcut takes it out of the menu config and keeps it in the list; showing it brings it back', async (t) => {
  const { call, config, images } = await setup(t);
  const a = await add(call, 'A', 'https://a.example/', { icons: icons() }), b = await add(call, 'B', 'https://b.example/');
  assert.deepEqual(menuIds(config), [a, b]);
  assert.equal((await call('PATCH', `/api/shortcuts/${a}`, { body: { hidden: true } })).status, 200);
  assert.deepEqual(menuIds(config), [b]);
  assert.deepEqual(images().filter(f => f.startsWith('s')), [], 'icons of a hidden shortcut are tidied away');
  const list = (await call('GET', '/api/shortcuts')).json;
  assert.equal(list.length, 2); assert.equal(list.find(x => x.id === a).hidden, true); assert.equal(list.find(x => x.id === b).hidden, false);
  await call('PATCH', `/api/shortcuts/${a}`, { body: { hidden: false } });
  assert.deepEqual(menuIds(config), [a, b]);
  assert.equal(images().filter(f => f.startsWith('s')).length, ICON_SIZES.length, 'icons come back');
  assert.equal((await call('PATCH', `/api/shortcuts/${a}`, { body: { hidden: 'yes' } })).status, 400);
  assert.equal((await call('PATCH', '/api/shortcuts/9999', { body: { hidden: true } })).status, 404);
  assert.equal((await call('PATCH', `/api/shortcuts/${a}`, { as: 'usr', body: { hidden: true } })).status, 403);
});

test('show all / hide all, and the global switch leaves the per-shortcut choices alone', async (t) => {
  const { call, config } = await setup(t);
  const a = await add(call, 'A', 'https://a.example/'), b = await add(call, 'B', 'https://b.example/'), c = await add(call, 'C', 'https://c.example/');
  await call('PATCH', `/api/shortcuts/${b}`, { body: { hidden: true } });
  assert.deepEqual((await call('POST', '/api/visibility', { body: { hidden: true } })).json, { changed: 3 });
  assert.deepEqual(menuIds(config), []);
  assert.deepEqual((await call('POST', '/api/visibility', { body: { hidden: false, ids: [a, c] } })).json, { changed: 2 });
  assert.deepEqual(menuIds(config), [a, c]);
  assert.equal((await call('POST', '/api/visibility', { body: { hidden: false, ids: ['x'] } })).status, 400);
  await call('POST', '/api/visibility', { body: { hidden: false } });
  // the global switch: nothing in the menu, but who is hidden does not change
  await call('PATCH', `/api/shortcuts/${b}`, { body: { hidden: true } });
  assert.equal((await call('PUT', '/api/settings', { body: { enabled: false } })).json.enabled, false);
  assert.equal(config()['.url'], undefined); assert.ok(config()['custom-shortcuts.js']);
  assert.deepEqual((await call('GET', '/api/shortcuts')).json.filter(x => x.hidden).map(x => x.id), [b]);
  await call('PUT', '/api/settings', { body: { enabled: true } });
  assert.deepEqual(menuIds(config), [a, c], 'the shortcut that was hidden stays hidden');
});

test('settings: defaults, validation, admin only', async (t) => {
  const { call } = await setup(t);
  assert.deepEqual((await call('GET', '/api/settings')).json, { enabled: true, mark: false, monitor: false, autohide: false, desktop: false });
  assert.equal((await call('PUT', '/api/settings', { body: { mark: 'on' } })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { body: { nope: true } })).status, 400);
  assert.equal((await call('PUT', '/api/settings', { as: 'usr', body: { mark: true } })).status, 403);
  assert.equal((await call('PUT', '/api/settings', { body: { mark: true } })).json.mark, true);
  assert.equal((await call('GET', '/api/settings')).json.mark, true);
});

test('the title marker is only in the menu, never in the stored title, and is reversible', async (t) => {
  const { call, config } = await setup(t);
  const a = await add(call, 'Gitea', 'https://g.example/');
  await call('PUT', '/api/settings', { body: { mark: true } });
  assert.equal(config()['.url'][`SYNO.SDS.CustomShortcuts.S${a}`].title, 'Gitea *');
  assert.equal((await call('GET', '/api/shortcuts')).json[0].title, 'Gitea');
  await call('PUT', '/api/settings', { body: { mark: false } });
  assert.equal(config()['.url'][`SYNO.SDS.CustomShortcuts.S${a}`].title, 'Gitea');
});

test('changes are counted as pending until the menu is rebuilt (a restart), and reads never count', async (t) => {
  const { call } = await setup(t);
  assert.deepEqual((await call('GET', '/api/menu')).json, { pending: 0, fresh: [] });
  const a = await add(call, 'A', 'https://a.example/');
  await call('GET', '/api/shortcuts'); await call('GET', '/api/export');
  assert.equal((await call('GET', '/api/menu')).json.pending, 1);
  await call('PATCH', `/api/shortcuts/${a}`, { body: { hidden: true } });
  await call('PUT', `/api/shortcuts/${a}`, { body: { title: 'A2', url: 'https://a.example/' } });
  assert.equal((await call('GET', '/api/menu')).json.pending, 3);
});

// ---- export subsets and import modes ---------------------------------------------------------------------------------
test('export can be limited to chosen shortcuts and carries hidden', async (t) => {
  const { call } = await setup(t);
  const a = await add(call, 'A', 'https://a.example/'), b = await add(call, 'B', 'https://b.example/', { hidden: true }), c = await add(call, 'C', 'https://c.example/');
  const some = (await call('GET', `/api/export?ids=${b},${c}`)).json;
  assert.deepEqual(some.shortcuts.map(s => s.title), ['B', 'C']);
  assert.equal(some.shortcuts[0].hidden, true); assert.equal(some.shortcuts[1].hidden, undefined);
  assert.equal((await call('GET', '/api/export')).json.shortcuts.length, 3);
  assert.equal((await call('GET', `/api/export?ids=${a}`)).json.shortcuts.length, 1);
});

test('import modes: add skips what exists, upsert updates, replace swaps everything; dryRun changes nothing', async (t) => {
  const { call, config } = await setup(t);
  const a = await add(call, 'A', 'https://a.example/'), b = await add(call, 'B', 'https://b.example/');
  const file = (shortcuts, extra = {}) => ({ format: 'custom-shortcuts', schemaVersion: 2, shortcuts, ...extra });
  const imp = async (body) => (await call('POST', '/api/import', { body })).json;
  const titles = async () => (await call('GET', '/api/shortcuts')).json.map(s => s.title);
  const input = [{ title: 'A renamed', url: 'https://A.example' }, { title: 'B', url: 'https://b.example/' }, { title: 'C', url: 'https://c.example/' }, { title: 'C again', url: 'https://c.example' }];
  // preview first: nothing changes
  const pre = await imp(file(input, { mode: 'upsert', dryRun: true }));
  assert.deepEqual({ n: pre.new, u: pre.updated, same: pre.unchanged }, { n: ['C'], u: ['A renamed'], same: ['B'] });
  assert.deepEqual(pre.skipped, [{ title: 'C again', why: 'same address twice in the file' }]);
  assert.deepEqual(await titles(), ['A', 'B']);
  // default mode = add: existing addresses are skipped (host case and trailing slash ignored)
  const addRes = await imp(file(input));
  assert.deepEqual(addRes.new, ['C']); assert.equal(addRes.skipped.length, 3);
  assert.deepEqual(await titles(), ['A', 'B', 'C']);
  assert.deepEqual((await imp(file(input))).new, [], 'the same file again changes nothing');
  // upsert: A is updated in place (same id, same address kept), C is unchanged
  const up = await imp(file(input, { mode: 'upsert' }));
  assert.deepEqual(up.updated, ['A renamed']);
  const list = (await call('GET', '/api/shortcuts')).json;
  assert.equal(list.find(s => s.id === a).title, 'A renamed'); assert.equal(list.find(s => s.id === a).url, 'https://a.example/');
  assert.equal(list.length, 3);
  // replace swaps the lot, and reports how many it removed
  const preRep = await imp(file([{ title: 'Z', url: 'https://z.example/' }], { mode: 'replace', dryRun: true }));
  assert.equal(preRep.removed, 3); assert.equal((await call('GET', '/api/shortcuts')).json.length, 3);
  const rep = await imp(file([{ title: 'Z', url: 'https://z.example/' }], { mode: 'replace' }));
  assert.deepEqual(rep.new, ['Z']); assert.deepEqual(await titles(), ['Z']);
  assert.equal(Object.keys(config()['.url']).length, 1);
  assert.ok(!Object.keys(config()['.url']).some(k => k.endsWith(`S${a}`) || k.endsWith(`S${b}`)));
  assert.equal((await call('POST', '/api/import', { body: file([], { mode: 'wipe' }) })).status, 400);
});

test('import: the limit applies to the result, and upsert can change hidden', async (t) => {
  const { call } = await setup(t);
  const a = await add(call, 'A', 'https://a.example/');
  const r = await call('POST', '/api/import', { body: { format: 'custom-shortcuts', schemaVersion: 2, mode: 'upsert', shortcuts: [{ title: 'A', url: 'https://a.example/', hidden: true }] } });
  assert.deepEqual(r.json.updated, ['A']);
  assert.equal((await call('GET', '/api/shortcuts')).json.find(s => s.id === a).hidden, true);
});

// ---- liveness, fetch from address, reverse proxy rules -----------------------------------------------------------------
const Net = require('../recipe/spk/custom-shortcuts/src/net.js');
const listen = (handler) => new Promise((resolve) => { const srv = http.createServer(handler); srv.listen(0, '127.0.0.1', () => resolve(srv)); });
const base = (srv) => `http://127.0.0.1:${srv.address().port}`;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
const PNG_BYTES = Buffer.from(PNG.split(',')[1], 'base64');

test('liveness: any answer is up except gateway errors; refused and silent targets are down; redirects are not followed', async (t) => {
  const seen = [];
  const srv = await listen((req, res) => {
    seen.push({ url: req.url, cookie: req.headers.cookie, auth: req.headers.authorization });
    const code = Number(req.url.slice(1)) || 200;
    if (req.url === '/redir') { res.writeHead(302, { Location: '/target' }); return res.end(); }
    if (req.url === '/hang') return;   // never answers
    res.writeHead(code); res.end('x'.repeat(5000));
  });
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  for (const code of [200, 204, 301, 401, 403, 404, 500]) assert.equal((await Net.probe(`${base(srv)}/${code}`)).state, 'up', String(code));
  for (const code of [502, 503, 504, 520, 521, 522, 523, 524]) { const r = await Net.probe(`${base(srv)}/${code}`); assert.equal(r.state, 'down', String(code)); assert.match(r.reason, /gateway error/); }
  assert.equal((await Net.probe(`${base(srv)}/redir`)).code, 302, 'the redirect is the answer; it is not followed');
  assert.equal(seen.filter(x => x.url === '/target').length, 0);
  const gone = await Net.probe('http://127.0.0.1:1/'); assert.equal(gone.state, 'down'); assert.match(gone.reason, /ECONNREFUSED/);
  const slow = await Net.probe(`${base(srv)}/hang`, { timeout: 300 }); assert.equal(slow.state, 'down'); assert.match(slow.reason, /timed out/);
  assert.ok(seen.every(x => !x.cookie && !x.auth), 'no cookies or credentials are ever sent');
  assert.equal((await Net.probe('ftp://127.0.0.1/')).state, 'down');
});

test('check now returns a result per shortcut and the list carries the last result; monitor setting feeds /api/status', async (t) => {
  const srv = await listen((req, res) => { res.writeHead(req.url === '/dead' ? 502 : 404); res.end(); });
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const { call } = await setup(t);
  const up = await add(call, 'Up', `${base(srv)}/page`), down = await add(call, 'Down', `${base(srv)}/dead`), nothing = await add(call, 'Nothing', 'http://127.0.0.1:1/');
  assert.equal((await call('GET', '/api/shortcuts')).json[0].status, null, 'unknown until checked');
  const r = (await call('POST', '/api/check', { body: {} })).json.results;
  assert.equal(r[up].state, 'up'); assert.equal(r[down].state, 'down'); assert.equal(r[nothing].state, 'down');
  const list = (await call('GET', '/api/shortcuts')).json;
  assert.equal(list.find(x => x.id === up).status.state, 'up'); assert.ok(list.find(x => x.id === up).status.at > 0);
  assert.deepEqual(Object.keys((await call('POST', '/api/check', { body: { ids: [down] } })).json.results), [String(down)]);
  assert.equal((await call('POST', '/api/check', { as: 'usr', body: {} })).status, 403);
  // /api/status says nothing until monitoring is on; then any signed-in user gets the ones they can see
  assert.deepEqual((await call('GET', '/api/status', { as: 'usr' })).json, { monitor: false, down: [] });
  await call('PUT', '/api/settings', { body: { monitor: true } });
  await call('PUT', `/api/shortcuts/${down}`, { body: { title: 'Down', url: `${base(srv)}/dead`, audience: 'everyone' } });
  await call('POST', '/api/check', { body: {} });
  assert.deepEqual((await call('GET', '/api/status')).json, { monitor: true, down: [down, nothing].sort((a, b) => a - b) });
  assert.deepEqual((await call('GET', '/api/status', { as: 'usr' })).json, { monitor: true, down: [down] }, 'a non-administrator only learns about shortcuts they can see');
  assert.equal((await call('GET', '/api/status', { as: null })).status, 401);
});

test('automatic hiding: only after consecutive failures, never for a flapping target, undone after consecutive successes, one pending change per round', async (t) => {
  let mode = 'dead';
  const srv = await listen((req, res) => { res.writeHead(mode === 'dead' ? 503 : 200); res.end(); });
  t.after(() => { srv.closeAllConnections(); srv.close(); });
  const { call, config, app } = await setup(t);
  const a = await add(call, 'A', `${base(srv)}/`), b = await add(call, 'B', `${base(srv)}/`);
  await call('PUT', '/api/settings', { body: { autohide: true } });
  const pending = async () => (await call('GET', '/api/menu')).json.pending;
  const p0 = await pending();
  await app.tick(); await app.tick();
  assert.deepEqual(menuIds(config), [a, b], 'two failures are not enough');
  mode = 'ok'; await app.tick(); mode = 'dead';
  await app.tick(); await app.tick();
  assert.deepEqual(menuIds(config), [a, b], 'a good answer in between resets the count (flapping)');
  await app.tick();
  assert.deepEqual(menuIds(config), [], 'three in a row hides both');
  assert.equal(await pending(), p0 + 1, 'both shortcuts hidden in one round = one pending change');
  const list = (await call('GET', '/api/shortcuts')).json; assert.ok(list.every(x => x.autoHidden && !x.hidden));
  mode = 'ok'; await app.tick(); await app.tick();
  assert.deepEqual(menuIds(config), [], 'still hidden after two good answers');
  await app.tick();
  assert.deepEqual(menuIds(config), [a, b], 'back after three good answers');
  // turning the option off brings automatically hidden shortcuts back at once
  mode = 'dead'; for (let i = 0; i < 3; i++) await app.tick();
  assert.deepEqual(menuIds(config), []);
  await call('PUT', '/api/settings', { body: { autohide: false } });
  assert.deepEqual(menuIds(config), [a, b]);
  // a shortcut hidden by hand is not checked and not flipped by the monitor
  await call('PATCH', `/api/shortcuts/${a}`, { body: { hidden: true } }); await call('PUT', '/api/settings', { body: { autohide: true } });
  for (let i = 0; i < 4; i++) await app.tick();
  assert.deepEqual((await call('GET', '/api/shortcuts')).json.map(x => [x.id, x.hidden, x.autoHidden]), [[a, true, false], [b, false, true]]);
});

test('fetch from address: manifest and page tags give a title, comment and the biggest icon; text is cleaned; sign-in pages give no title', async (t) => {
  const site = await listen((req, res) => {
    const send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
    if (req.url === '/') return send('text/html', `<html><head><title>Wiki &amp; Notes | My NAS</title><meta name="description" content="Team  notes &lt;b&gt;here&lt;/b&gt;‮">
      <link rel="manifest" href="/m.json"><link rel="icon" href="/small.png" sizes="16x16"><link rel="apple-touch-icon" href="/touch.png"></head></html>`);
    if (req.url === '/m.json') return send('application/manifest+json', JSON.stringify({ name: 'Notes App', description: 'From the manifest', icons: [{ src: '/svg', type: 'image/svg+xml', sizes: 'any' }, { src: '/small.png', sizes: '48x48' }] }));
    if (req.url === '/svg') return send('image/svg+xml', SVG);
    if (req.url === '/small.png' || req.url === '/touch.png') return send('image/png', PNG_BYTES);
    if (req.url === '/plain') return send('text/html', '<title>Dashboard | Plain host</title><link rel="icon" href="/touch.png" sizes="180x180">');
    if (req.url === '/bad') return send('text/html', '<title>x</title><link rel="icon" href="/nothing">');
    if (req.url === '/login') return send('text/html', '<title>Sign in</title>');
    if (req.url === '/jump') { res.writeHead(302, { Location: '/auth/login?next=/' }); return res.end(); }
    if (req.url === '/auth/login') return send('text/html', '<title>My Secret App</title>');
    res.writeHead(404); res.end('no');
  });
  t.after(() => { site.closeAllConnections(); site.close(); });
  const { call } = await setup(t);
  const f = async (path) => (await call('POST', '/api/fetch', { body: { url: base(site) + path } }));
  const full = (await f('/')).json;
  assert.equal(full.title, 'Notes App', 'the manifest name wins');
  assert.equal(full.comment, 'From the manifest');
  assert.equal(full.icon.type, 'image/svg+xml', 'the largest icon wins (an SVG scales to any size)');
  assert.match(full.icon.dataUrl, /^data:image\/svg\+xml;base64,/);
  const plain = (await f('/plain')).json;
  assert.equal(plain.title, 'Dashboard', 'the page title is used when there is no manifest; the site-name suffix is trimmed');
  const generic = (await f('/login')).json; assert.equal(generic.title, '', 'a generic sign-in title is not suggested');
  const jump = (await f('/jump')).json; assert.equal(jump.title, '', 'a redirect to a login page gives no title'); assert.match(jump.notes.join(' '), /sign-in page/);
  const nop = (await f('/bad')).json; assert.equal(nop.icon, null); assert.match(nop.notes.join(' '), /No usable icon/);
  // text from a page is cleaned before it is offered
  const cleaned = Net.clean('Team  notes <b>here</b>‮ & more', 'comment'); assert.equal(cleaned, 'Team notes here & more');
  assert.equal(Net.clean('x'.repeat(100), 'title').length, 60); assert.equal(Net.clean('<<>>', 'title'), '');
  assert.equal((await call('POST', '/api/fetch', { body: { url: 'ftp://x/' } })).status, 400);
  assert.equal((await call('POST', '/api/fetch', { body: { url: 'http://127.0.0.1:1/' } })).status, 502);
  assert.equal((await call('POST', '/api/fetch', { as: 'usr', body: { url: base(site) } })).status, 403);
  // titles with a site-name suffix keep the part that names the host
  assert.equal(Net.trimTitle('Dashboard | gitea', 'gitea.example.com'), 'Dashboard | gitea'.split(' | ')[1]);
  assert.equal(Net.trimTitle('Plain', 'x.example'), 'Plain');
});

test('fetch from address: big pages and images are cut off, and redirects are capped', async (t) => {
  const site = await listen((req, res) => {
    if (req.url === '/big') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(Buffer.concat([PNG_BYTES, Buffer.alloc(2 * 1024 * 1024)])); }
    if (req.url.startsWith('/loop')) { res.writeHead(302, { Location: '/loop' + Math.random() }); return res.end(); }
    if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<title>T</title><link rel="icon" href="/big" sizes="512x512">'); }
    res.writeHead(404); res.end();
  });
  t.after(() => { site.closeAllConnections(); site.close(); });
  const r = await Net.fetchFromAddress(base(site) + '/');
  assert.equal(r.icon, null, 'an icon over the size limit is not used');
  await assert.rejects(() => Net.getBytes(base(site) + '/loop'), /too many redirects/);
});

test('reverse proxy rules are read through DSM as the administrator; failures say so', async (t) => {
  const { call, dsm } = await setup(t);
  dsm.proxy = [
    { UUID: 'u1', description: 'wiki', frontend: { fqdn: 'Wiki.Example.Test', port: 443, protocol: 1 }, backend: { fqdn: 'localhost', port: 3008, protocol: 0 } },
    { UUID: 'u2', description: 'plain', frontend: { fqdn: 'plain.test', port: 8080, protocol: 0 }, backend: {} },
    { UUID: 'u3', frontend: null },
  ];
  const r = (await call('GET', '/api/proxy')).json.rules;
  assert.deepEqual(r.map(x => [x.description, x.url, x.scheme, x.host, x.port]), [['wiki', 'https://wiki.example.test/', 'https', 'wiki.example.test', 443], ['plain', 'http://plain.test:8080/', 'http', 'plain.test', 8080]]);
  assert.equal((await call('GET', '/api/proxy', { as: 'usr' })).status, 403);
  dsm.failProxy = true; assert.equal((await call('GET', '/api/proxy')).status, 502);
});

// ---- privilege rules kept in step by the package scripts (rules.js, run as root by start and uninstall) --------------
const Priv = require('../recipe/spk/custom-shortcuts/src/rules.js');
function fakeSynowebapi(initial) {
  const rules = new Set(initial), calls = [];
  const run = async (args) => {
    const p = Object.fromEntries(args.map(a => { const i = a.indexOf('='); return [a.slice(0, i), a.slice(i + 1)]; }));
    calls.push(p.method);
    const log = '2026-11-29T00:00:00 some log line\n';
    if (p.method === 'get') { const pre = `${p.entity_type}/${p.entity_name}/`; return log + JSON.stringify({ success: true, data: { rules: [...rules].filter(k => k.startsWith(pre)).map(k => ({ app_id: k.slice(pre.length), allow_ip: ['0.0.0.0'] })).concat([{ app_id: 'SYNO.SDS.Other.App', allow_ip: ['0.0.0.0'] }]) } }); }
    for (const r of JSON.parse(p.rules)) { const k = `${r.entity_type}/${r.entity_name}/${r.app_id}`; if (p.method === 'set') rules.add(k); else rules.delete(k); }
    return log + JSON.stringify({ success: true });
  };
  return { run, rules, calls };
}

test('the server writes who may see each shown shortcut for the start script; hidden ones are left out', async (t) => {
  const { call, ui } = await setup(t);
  const a = await add(call, 'A', 'https://a.example/'), b = await add(call, 'B', 'https://b.example/', { audience: 'everyone' }), c = await add(call, 'C', 'https://c.example/');
  await call('PATCH', `/api/shortcuts/${c}`, { body: { hidden: true } });
  const file = path.join(path.dirname(path.join(ui, 'x')), '..', 'db.sqlite');   // db sits in the temp dir beside the ui dir
  const rules = JSON.parse(fs.readFileSync(path.join(path.dirname(file), 'rules.json'), 'utf8'));
  assert.deepEqual(rules, { [a]: 'admins', [b]: 'everyone' });
});

test('rules.js sync sends only the differences and clear removes only this package\'s rules', async (t) => {
  const P = Priv.PREFIX;
  const fx = fakeSynowebapi([`group/administrators/${P}1`, `everyone/everyone/${P}2`, `group/administrators/${P}9`, 'group/administrators/SYNO.SDS.Mine']);
  // 1 stays, 2 moves from everyone to admins, 3 is new for everyone, 9 is gone; someone else's rule is untouched
  const r = await Priv.sync(fx.run, { 1: 'admins', 2: 'admins', 3: 'everyone' });
  assert.deepEqual(r, { set: 2, deleted: 2 });
  assert.deepEqual([...fx.rules].sort(), [`everyone/everyone/${P}3`, `group/administrators/${P}1`, `group/administrators/${P}2`, 'group/administrators/SYNO.SDS.Mine'].sort());
  const again = fakeSynowebapi([...fx.rules]); assert.deepEqual(await Priv.sync(again.run, { 1: 'admins', 2: 'admins', 3: 'everyone' }), { set: 0, deleted: 0 });
  assert.ok(!again.calls.includes('set') && !again.calls.includes('delete'), 'nothing to change = DSM is not called, so Log Center stays quiet');
  assert.deepEqual(await Priv.clear(fx.run), { set: 0, deleted: 3 });
  assert.deepEqual([...fx.rules], ['group/administrators/SYNO.SDS.Mine']);
  await assert.rejects(() => Priv.sync(async () => 'no json here', {}), /unreadable answer/);
  await assert.rejects(() => Priv.sync(async () => '{"success":false,"error":{"code":119}}', {}), /refused/);
});

// ---- the published JSON Schema must describe what the package really writes and reads ---------------------------------
// A small validator for the subset of JSON Schema the files use, so the test needs no dependency.
function validate(schema, value, root = schema, at = '$') {
  const errs = [];
  if (schema.$ref) return validate(root.$defs[schema.$ref.split('/').pop()], value, root, at);
  const typeOk = (t) => t === 'object' ? value && typeof value === 'object' && !Array.isArray(value) : t === 'array' ? Array.isArray(value) : t === 'string' ? typeof value === 'string' : t === 'boolean' ? typeof value === 'boolean' : true;
  if (schema.type && !typeOk(schema.type)) return [`${at}: expected ${schema.type}`];
  if ('const' in schema && value !== schema.const) errs.push(`${at}: must be ${schema.const}`);
  if (schema.enum && !schema.enum.includes(value)) errs.push(`${at}: must be one of ${schema.enum}`);
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errs.push(`${at}: too short`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errs.push(`${at}: too long`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errs.push(`${at}: does not match ${schema.pattern}`);
  }
  if (Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errs.push(`${at}: too many items`);
    if (schema.items) value.forEach((v, i) => errs.push(...validate(schema.items, v, root, `${at}[${i}]`)));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const r of schema.required || []) if (!(r in value)) errs.push(`${at}: missing ${r}`);
    for (const [k, sub] of Object.entries(schema.properties || {})) if (k in value && value[k] !== undefined) errs.push(...validate(sub, value[k], root, `${at}.${k}`));
    if (schema.additionalProperties === false) for (const k of Object.keys(value)) if (!(k in (schema.properties || {}))) errs.push(`${at}: unexpected ${k}`);
  }
  if (schema.anyOf && !schema.anyOf.some(s => validate(s, value, root, at).length === 0)) errs.push(`${at}: matches none of anyOf`);
  return errs;
}
const SCHEMAS = Object.fromEntries([1, 2].map(v => [v, JSON.parse(fs.readFileSync(path.join(__dirname, `../schema/custom-shortcuts-v${v}.schema.json`), 'utf8'))]));

test('a real export validates against the published schema; documented rules the schema states are enforced by it too', async (t) => {
  const { call } = await setup(t);
  await add(call, 'Full', 'https://full.example:8443/a?b=1', { comment: 'note', audience: 'everyone', hidden: true, icons: icons() });
  await add(call, 'Plain', 'http://plain.example/');
  const exp = (await call('GET', '/api/export')).json;
  assert.deepEqual(validate(SCHEMAS[2], JSON.parse(JSON.stringify(exp))), []);
  assert.equal(SCHEMAS[2].properties.schemaVersion.const, exp.schemaVersion, 'the schema file for the current version exists');
  // a file the application hands out without a host is valid too
  const tpl = { format: 'custom-shortcuts', schemaVersion: 2, shortcuts: [{ title: 'T', urlTemplate: 'https://{host}:9000/' }] };
  assert.deepEqual(validate(SCHEMAS[2], tpl), []);
  // old files still validate against their own version
  assert.deepEqual(validate(SCHEMAS[1], { format: 'custom-shortcuts', schemaVersion: 1, shortcuts: [{ title: 'Old', url: 'https://o.example/' }] }), []);
  // what the schema rejects, the server rejects as well
  const bad = [
    { title: '', url: 'https://a.example/' }, { title: 'x'.repeat(61), url: 'https://a.example/' }, { title: 'a', url: 'ftp://a.example/' },
    { title: 'a', url: 'https://a.example/', audience: 'nobody' }, { title: 'a', url: 'https://a.example/', comment: 'x'.repeat(201) },
    { title: 'a', url: 'https://a.example/ x' },
    { title: 'a', url: 'https://a.example/', icons: { 16: PNG } }, { title: 'a' },
  ];
  for (const sc of bad) {
    const file = { format: 'custom-shortcuts', schemaVersion: 2, shortcuts: [sc] };
    assert.notDeepEqual(validate(SCHEMAS[2], file), [], 'schema rejects ' + JSON.stringify(sc).slice(0, 60));
    assert.equal((await call('POST', '/api/import', { body: file })).status, 400, 'server rejects ' + JSON.stringify(sc).slice(0, 60));
  }
  assert.notDeepEqual(validate(SCHEMAS[2], { ...exp, schemaVersion: 1 }), [], 'a v2 file is not a v1 file');
});

// ---- what the desktop code needs: who sees what, new entries, desktop icons -------------------------------------------
test('/api/desktop: every signed-in user gets the shortcuts they can see, only when the administrator turned desktop icons on', async (t) => {
  const { call } = await setup(t);
  const a = await add(call, 'Admin only', 'https://a.example/'), e = await add(call, 'For all', 'https://e.example/', { audience: 'everyone' }), h = await add(call, 'Hidden', 'https://h.example/', { audience: 'everyone', hidden: true });
  assert.deepEqual((await call('GET', '/api/desktop')).json, { enabled: false, ids: [a, e].sort((x, y) => x - y) }, 'off by default; hidden ones are never listed');
  assert.deepEqual((await call('GET', '/api/desktop', { as: 'usr' })).json.ids, [e]);
  await call('PUT', '/api/settings', { body: { desktop: true } });
  assert.equal((await call('GET', '/api/desktop', { as: 'usr' })).json.enabled, true);
  await call('PUT', '/api/settings', { body: { enabled: false } });
  assert.deepEqual((await call('GET', '/api/desktop')).json, { enabled: false, ids: [] }, 'the global switch empties the desktop list too');
  assert.equal((await call('GET', '/api/desktop', { as: null })).status, 401);
});

test('entries that are new in the menu are reported once for the highlight; reading never adds any', async (t) => {
  const { call } = await setup(t);
  const a = await add(call, 'A', 'https://a.example/'), b = await add(call, 'B', 'https://b.example/', { hidden: true });
  assert.deepEqual((await call('GET', '/api/menu')).json.fresh, [a], 'a new hidden shortcut is not in the menu, so nothing to highlight');
  await call('PATCH', `/api/shortcuts/${b}`, { body: { hidden: false } });
  assert.deepEqual((await call('GET', '/api/menu')).json.fresh.sort(), [a, b].sort());
  await call('GET', '/api/shortcuts'); await call('GET', '/api/export');
  const imp = await call('POST', '/api/import', { body: { format: 'custom-shortcuts', schemaVersion: 2, shortcuts: [{ title: 'C', url: 'https://c.example/' }, { title: 'D', url: 'https://d.example/', hidden: true }] } });
  assert.deepEqual(imp.json.new, ['C', 'D']);
  assert.equal((await call('GET', '/api/menu')).json.fresh.length, 3, 'imported visible ones count, hidden ones do not');
});
