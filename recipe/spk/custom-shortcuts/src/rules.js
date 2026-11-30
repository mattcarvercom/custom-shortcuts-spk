#!/usr/bin/env node
'use strict';
// Run by the package's own start and uninstall scripts, as root (never by the web server): keeps DSM's app privilege
// rules, which decide who sees each shortcut in the menu, in step with the saved shortcuts.
//   rules.js sync <rules.json>   make DSM's rules match the list the server last wrote (shortcut id -> audience)
//   rules.js clear               remove every rule this package created (used when the package is uninstalled)
// Only the differences are sent to DSM, because it logs every set and delete it receives, even a no-op.

const fs = require('node:fs');
const { execFile } = require('node:child_process');

const PREFIX = 'SYNO.SDS.CustomShortcuts.S';
const SYNOWEBAPI = '/usr/syno/bin/synowebapi';
const ENTITY = { admins: { entity_type: 'group', entity_name: 'administrators' }, everyone: { entity_type: 'everyone', entity_name: 'everyone' } };

const defaultRun = (args) => new Promise((resolve, reject) => {
  execFile(SYNOWEBAPI, ['--exec', ...args], { timeout: 30000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
});
// synowebapi prints a log line before the JSON answer
function answer(out) {
  const at = out.search(/(^|\n)\{/);
  if (at < 0) throw new Error('unreadable answer from synowebapi');
  const j = JSON.parse(out.slice(at).trim());
  if (j.success !== true) throw new Error('DSM refused: ' + JSON.stringify(j.error || j));
  return j;
}
async function current(run, entity) {
  const j = answer(await run(['api=SYNO.Core.AppPriv.Rule', 'method=get', 'version=1', `entity_type=${entity.entity_type}`, `entity_name=${entity.entity_name}`]));
  const rules = (j.data && Array.isArray(j.data.rules)) ? j.data.rules : [];
  return new Set(rules.filter(r => r && typeof r.app_id === 'string' && r.app_id.startsWith(PREFIX) && Array.isArray(r.allow_ip) && r.allow_ip.includes('0.0.0.0')).map(r => r.app_id));
}
async function send(run, method, rules) {
  if (rules.length) answer(await run(['api=SYNO.Core.AppPriv.Rule', `method=${method}`, 'version=1', `rules=${JSON.stringify(rules)}`]));
}
// want: { "<shortcut id>": "admins" | "everyone" }
async function sync(run, want) {
  const have = { admins: await current(run, ENTITY.admins), everyone: await current(run, ENTITY.everyone) };
  const del = [], set = [], wanted = new Set();
  for (const [id, aud] of Object.entries(want)) {
    if (aud !== 'admins' && aud !== 'everyone') continue;
    const app = PREFIX + id, other = aud === 'admins' ? 'everyone' : 'admins';
    wanted.add(app);
    if (have[other].has(app)) del.push({ ...ENTITY[other], app_id: app });
    if (!have[aud].has(app)) set.push({ ...ENTITY[aud], app_id: app, allow_ip: ['0.0.0.0'] });
  }
  for (const [k, e] of Object.entries(ENTITY)) for (const app of have[k]) if (!wanted.has(app)) del.push({ ...e, app_id: app });   // rules for shortcuts that are gone
  await send(run, 'delete', del); await send(run, 'set', set);
  return { set: set.length, deleted: del.length };
}
async function clear(run) { return sync(run, {}); }

async function main(argv) {
  const [cmd, file] = argv;
  if (cmd === 'clear') return clear(defaultRun);
  if (cmd === 'sync' && file) {
    let want = {};
    try { want = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { set: 0, deleted: 0 }; }   // nothing saved yet: nothing to do
    return sync(defaultRun, want);
  }
  throw new Error('usage: rules.js sync <rules.json> | clear');
}
if (require.main === module) main(process.argv.slice(2)).then((r) => console.log('privileges:', JSON.stringify(r)), (e) => { console.error('privileges:', e.message); process.exit(1); });
module.exports = { sync, clear, current, answer, PREFIX };
