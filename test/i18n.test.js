// The management window's translations: every language has every key with the same {placeholders}, every key the page
// uses exists, nothing is left unused, and the files are wired into the server, the page and the package build.
// Run: node --test test/i18n.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = path.join(__dirname, '../recipe/spk/custom-shortcuts');
const WEB = path.join(SRC, 'src/web');
const read = (p) => fs.readFileSync(p, 'utf8');
const CODES = ['enu', 'chs', 'fre', 'ger', 'ita', 'jpn', 'ptb', 'rus', 'spn'];

function load(code) {
  let table = null;
  vm.runInNewContext(read(path.join(WEB, 'lang', code + '.js')), { I18N: { add: (c, t) => { assert.equal(c, code, code + '.js registers itself under its own code'); table = t; } } });
  assert.ok(table, code + '.js registers a table');
  return table;
}
const T = Object.fromEntries(CODES.map((c) => [c, load(c)]));
const holes = (s) => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(',');
const PLURAL = /\.(one|few|many|other)$/;

test('every language has exactly the English keys (Russian also .few and .many)', () => {
  const en = Object.keys(T.enu);
  assert.ok(en.length > 150);
  for (const code of CODES.slice(1)) {
    const got = new Set(Object.keys(T[code]));
    const missing = en.filter((k) => !got.has(k));
    const extra = [...got].filter((k) => !(k in T.enu) && !(code === 'rus' && /\.(few|many)$/.test(k) && (k.replace(PLURAL, '.other') in T.enu)));
    assert.deepEqual(missing, [], code + ' is missing keys');
    assert.deepEqual(extra, [], code + ' has keys English does not');
  }
  for (const k of en) if (k.endsWith('.one')) assert.ok(k.replace(/\.one$/, '.other') in T.enu, k + ' needs a .other');
  assert.ok(Object.keys(T.rus).some((k) => k.endsWith('.few')) && Object.keys(T.rus).some((k) => k.endsWith('.many')));
});

test('every translation keeps the {placeholders} of the English text, and no text is empty', () => {
  for (const code of CODES.slice(1)) {
    for (const [k, v] of Object.entries(T[code])) {
      assert.ok(typeof v === 'string' && v.trim() !== '' || k === 'join' || k === 'dot', code + ' ' + k + ' is empty');
      const base = k in T.enu ? k : k.replace(PLURAL, '.other');
      assert.equal(holes(v), holes(T.enu[base]), code + ' ' + k + ' placeholders differ from English');
    }
  }
});

test('texts are free of the characters that break the page or the build', () => {
  for (const code of CODES) for (const [k, v] of Object.entries(T[code])) {
    assert.ok(!/[<>]/.test(v) || k === 'v.markup' || k === 'v.url.chars', code + ' ' + k + ' contains markup characters');
    assert.ok(!new RegExp('[\\r\\u2028\\u2029]').test(v), code + ' ' + k + ' has a line separator');
  }
});

test('the page and the scripts only use keys that exist, and every key is used', () => {
  const html = read(path.join(WEB, 'index.html')), app = read(path.join(WEB, 'app.js')), valid = read(path.join(WEB, 'validate.js'));
  const keys = new Set(Object.keys(T.enu).map((k) => k.replace(PLURAL, '')));
  const used = new Set();
  for (const m of html.matchAll(/data-i(?:-title|-aria|-ph|-tip)?="([^"]+)"/g)) { assert.ok(keys.has(m[1]), 'index.html uses unknown key ' + m[1]); used.add(m[1]); }
  for (const m of app.matchAll(/\bTN?\(\s*'([^']+)'/g)) { assert.ok(keys.has(m[1]), 'app.js uses unknown key ' + m[1]); used.add(m[1]); }
  for (const m of app.matchAll(/'((?:err|why|note|proxy|v|sug|aud|hidden|icon|ed|row|set|desk|imp|mode|apply|start|fetch|docker|empty)\.[a-z0-9.]+)'/g)) { if (keys.has(m[1])) used.add(m[1]); }
  for (const m of valid.matchAll(/'(v\.[a-z.]+)'/g)) used.add(m[1]);
  for (const k of keys) if (!used.has(k)) assert.fail('key ' + k + ' is not used anywhere');
});

test('the checks shared with the server say the same thing in English as the English file', () => {
  const Rules = require(path.join(WEB, 'validate.js'));
  for (const [k, v] of Object.entries(Rules.MESSAGES)) assert.equal(T.enu[k], v, k + ' differs between validate.js and lang/enu.js');
  const seen = [];
  Rules.translate((k, p) => { seen.push(k); return k === 'v.required' ? 'Le titre est obligatoire' : k; });
  assert.equal(Rules.title(''), 'Le titre est obligatoire');
  assert.match(Rules.url('example.com'), /http:\/\/ or https/, 'a key the translator does not know falls back to English');
  Rules.translate(null);
  assert.equal(Rules.title(''), 'Title is required');
});

test('plural forms follow each language; a missing form falls back inside the language, then English', () => {
  const I18N = require(path.join(WEB, 'i18n.js'));
  CODES.forEach((c) => I18N.add(c, T[c]));
  I18N.use('rus');
  assert.equal(I18N.tn('pending', 1), '1 изменение ещё не в меню DSM');
  assert.equal(I18N.tn('pending', 2), '2 изменения ещё не в меню DSM');
  assert.equal(I18N.tn('pending', 5), '5 изменений ещё не в меню DSM');
  assert.equal(I18N.tn('pending', 21), '21 изменение ещё не в меню DSM');
  I18N.use('enu');
  assert.equal(I18N.tn('pending', 1), '1 change not in the DSM menu yet');
  assert.equal(I18N.tn('pending', 0), '0 changes not in the DSM menu yet');
  I18N.use('jpn');
  assert.equal(I18N.tn('pending', 3), '3 件の変更がまだ DSM メニューに反映されていません');
  I18N.use('fre');
  assert.equal(I18N.t('proxy.reading', { i: 2, n: 5 }), 'Lecture de 2 sur 5…');
  assert.equal(I18N.t('no.such.key'), 'no.such.key');
  I18N.use('xx');   // a language that is not translated shows English
  assert.equal(I18N.t('save'), 'Save');
  I18N.use('enu');
});

test('every language file is served, loaded by the page and installed by the package build', () => {
  const server = read(path.join(SRC, 'src/server.js')), html = read(path.join(WEB, 'index.html')), make = read(path.join(SRC, 'Makefile'));
  for (const c of CODES) {
    assert.ok(server.includes("'" + c + "'"), c + ' is served');
    assert.ok(html.includes('src="lang/' + c + '.js"'), c + ' is loaded by the page');
  }
  assert.ok(html.indexOf('src="i18n.js"') < html.indexOf('lang/enu.js') && html.indexOf('lang/spn.js') < html.indexOf('src="validate.js"') && html.indexOf('src="validate.js"') < html.indexOf('src="app.js"'));
  assert.match(make, /src\/web\/i18n\.js/); assert.match(make, /src\/web\/lang\/\*\.js/);
  assert.deepEqual(fs.readdirSync(path.join(WEB, 'lang')).sort(), CODES.map((c) => c + '.js').sort());
});

test('the DSM desktop side: the language goes to the page, and the desktop texts and the "can\'t open" page are translated for every language', () => {
  const app = path.join(SRC, 'src/app');
  const desktop = read(path.join(app, 'custom-shortcuts.js'));
  assert.match(desktop, /"&l=" \+ lang/, 'the language code goes into the address');
  assert.match(desktop, /\/\^\[a-z\]\{3\}\$\/\.test\(_S\("lang"\)\)/, 'only a three-letter code is passed on');
  const make = read(path.join(SRC, 'Makefile'));
  assert.match(make, /for l in enu chs fre ger ita jpn ptb rus spn/);
  assert.match(make, /unavailable-text\.js/);
  // DSM texts: same keys in every language; the values may not hold a double quote (it ends the value)
  const parse = (code) => { const out = {}; let sec = ''; for (const line of read(path.join(app, 'texts', code, 'strings')).split('\n')) { const h = /^\[(\w+)\]$/.exec(line); if (h) { sec = h[1]; continue; } const kv = /^(\w+)="(.*)"$/.exec(line); if (kv) out[sec + '.' + kv[1]] = kv[2]; else assert.ok(line.trim() === '', code + ': unexpected line ' + line); } return out; };
  const en = parse('enu');
  for (const k of ['cs.restart_failed', 'cs.close_one', 'cs.close_other', 'cs.close_hint', 'app.displayname']) assert.ok(en[k], 'enu has ' + k);
  for (const code of CODES.slice(1)) {
    const t = parse(code);
    for (const k of Object.keys(en)) assert.ok(t[k], code + ' texts lack ' + k);
    for (const k of ['cs.close_one', 'cs.close_other']) assert.ok(t[k].includes('{n}'), code + ' ' + k + ' keeps {n}');
  }
  // the "can't open" page: one block per language with the same keys as English
  const U = {}; vm.runInNewContext(read(path.join(app, 'unavailable-text.js')), { window: U });
  const keys = Object.keys(U.UNAVAILABLE_TEXT.enu);
  const html = read(path.join(app, 'unavailable.html'));
  for (const m of html.matchAll(/data-u="([^"]+)"/g)) assert.ok(keys.includes(m[1]), 'unavailable.html uses unknown key ' + m[1]);
  for (const code of CODES) {
    assert.deepEqual(Object.keys(U.UNAVAILABLE_TEXT[code]), keys, code + ' has the same keys, same order');
    for (const k of keys) assert.equal((U.UNAVAILABLE_TEXT[code][k].match(/\*\*/g) || []).length % 2, 0, code + ' ' + k + ' has balanced **bold**');
  }
});
