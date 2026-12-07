// User configuration: config dir resolution, deep merge of weights overrides, missing and invalid files,
// report defaults (machines fallback, reports dir) and the shipped example files.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir, hostname } from 'node:os';
import { configDir, deepMerge, loadWeightsFile, loadRoutinesFile, loadMachinesFile } from '../lib/userconfig.mjs';
import { resolveMachines, reportsDir } from '../report.mjs';
import { compileRoutines } from '../lib/routines.mjs';
import { parseCron } from '../lib/cron.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const collectorDir = join(here, '..', '..');
const defaults = join(collectorDir, 'weights.json');
const tmp = mkdtempSync(join(collectorDir, 'test', '.tmp-config-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const old: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return fn(); } finally { for (const k of Object.keys(old)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
}

test('configDir: LONGHALL_CONFIG_DIR, then LONGHALL_PREFIX/config, then ~/.config/longhall', () => {
  assert.equal(withEnv({ LONGHALL_CONFIG_DIR: '/etc/longhall-test', LONGHALL_PREFIX: '/opt/y' }, configDir), '/etc/longhall-test');
  assert.equal(withEnv({ LONGHALL_CONFIG_DIR: undefined, LONGHALL_PREFIX: '/opt/y' }, configDir), '/opt/y/config');
  assert.equal(withEnv({ LONGHALL_CONFIG_DIR: undefined, LONGHALL_PREFIX: undefined }, configDir), join(homedir(), '.config', 'longhall'));
  assert.equal(withEnv({ LONGHALL_CONFIG_DIR: '~/cfg', LONGHALL_PREFIX: undefined }, configDir), join(homedir(), 'cfg'));
});

test('deepMerge: nested objects merge, arrays and scalars replace, inputs are not mutated', () => {
  const base = { a: 1, o: { x: 1, y: { z: 2, keep: true } }, arr: [1, 2, 3], s: 'base' };
  const over = { a: 2, o: { y: { z: 9 }, n: 'new' }, arr: [7], extra: { q: 1 }, u: undefined };
  const m = deepMerge(base, over) as any;
  assert.deepEqual(m, { a: 2, o: { x: 1, y: { z: 9, keep: true }, n: 'new' }, arr: [7], s: 'base', extra: { q: 1 } });
  assert.deepEqual(base, { a: 1, o: { x: 1, y: { z: 2, keep: true } }, arr: [1, 2, 3], s: 'base' }, 'base unchanged');
  assert.equal(deepMerge(base, undefined), base);
  assert.deepEqual(deepMerge({ o: { x: 1 } }, { o: null }), { o: null }, 'null replaces');
  assert.deepEqual(deepMerge({ o: [1] }, { o: { a: 1 } }), { o: { a: 1 } }, 'object replaces array');
});

test('loadWeightsFile: missing override = defaults, override merged over defaults', () => {
  const d = JSON.parse(readFileSync(defaults, 'utf8'));
  assert.deepEqual(loadWeightsFile(defaults, join(tmp, 'nope.json')), d);
  assert.deepEqual(loadWeightsFile(defaults, null), d);
  const ov = join(tmp, 'weights.json');
  writeFileSync(ov, JSON.stringify({ weekly: { luPerPercent: 2100000, plan: 'Max 5x', separatePoolModels: [] }, lu: { modelFactors: { 'claude-new-9': { factor: 0.5, status: 'measured' } } } }));
  const w = loadWeightsFile(defaults, ov);
  assert.equal(w.weekly.luPerPercent, 2100000);
  assert.equal(w.weekly.plan, 'Max 5x');
  assert.equal(w.weekly.usdPerPercent, d.weekly.usdPerPercent, 'untouched keys keep defaults');
  assert.deepEqual(w.weekly.separatePoolModels, [], 'arrays replace');
  assert.equal(w.lu.modelFactors['claude-new-9'].factor, 0.5);
  assert.equal(w.lu.modelFactors['claude-opus-5-5'].factor, d.lu.modelFactors['claude-opus-5-5'].factor, 'other factors kept');
  assert.equal(w.lu.tokenWeights.output, d.lu.tokenWeights.output);
});

test('loadWeightsFile: invalid override JSON throws a clear error naming the file', () => {
  const bad = join(tmp, 'bad-weights.json');
  writeFileSync(bad, '{ "weekly": ');
  assert.throws(() => loadWeightsFile(defaults, bad), (e: Error) => e.message.includes('Invalid JSON') && e.message.includes(bad));
  const arr = join(tmp, 'arr-weights.json');
  writeFileSync(arr, '[1]');
  assert.throws(() => loadWeightsFile(defaults, arr), /expected a JSON object/);
});

test('loadRoutinesFile / loadMachinesFile: missing files, wrapped and bare arrays, invalid shape', () => {
  assert.deepEqual(loadRoutinesFile(join(tmp, 'missing-routines.json')), []);
  assert.equal(loadMachinesFile(join(tmp, 'missing-machines.json')), null);
  const r = join(tmp, 'routines.json');
  writeFileSync(r, JSON.stringify({ _readme: 'x', routines: [{ name: 'nightly', machine: 'devbox', cwd: '/home/dev/acme-app', cron: '0 3 * * *' }] }));
  assert.equal(loadRoutinesFile(r)[0].name, 'nightly');
  writeFileSync(r, JSON.stringify([{ name: 'bare', machine: 'devbox', cwd: '/x', cron: '0 3 * * *' }]));
  assert.equal(loadRoutinesFile(r)[0].name, 'bare');
  writeFileSync(r, JSON.stringify({ routines: 'nope' }));
  assert.throws(() => loadRoutinesFile(r), /Invalid routines file/);
  const m = join(tmp, 'machines.json');
  writeFileSync(m, JSON.stringify({ machines: [{ name: 'laptop', type: 'local', tz: 'UTC' }] }));
  assert.deepEqual(loadMachinesFile(m), [{ name: 'laptop', type: 'local', tz: 'UTC' }]);
  writeFileSync(m, '{oops');
  assert.throws(() => loadMachinesFile(m), /Invalid JSON/);
});

test('report defaults: single local machine named after the host, tz filled in, reports dir from env', () => {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const def = resolveMachines(null);
  assert.equal(def.length, 1);
  assert.deepEqual(def[0], { name: hostname().replace(/\.local$/, ''), type: 'local', tz });
  assert.deepEqual(resolveMachines([{ name: 'devbox', type: 'ssh', ssh: ['dev@devbox.example'] } as any])[0], { name: 'devbox', type: 'ssh', ssh: ['dev@devbox.example'], tz });
  assert.equal(withEnv({ LONGHALL_REPORTS_DIR: '/srv/reports' }, reportsDir), '/srv/reports');
  assert.equal(withEnv({ LONGHALL_REPORTS_DIR: undefined }, reportsDir), join(homedir(), '.local', 'share', 'longhall', 'reports'));
});

test('example config files parse and contain only placeholder data', () => {
  const machines = loadMachinesFile(join(collectorDir, 'machines.example.json'))!;
  assert.ok(machines.some(m => m.type === 'local'));
  assert.ok(machines.some(m => m.type === 'ssh' && (m.ssh || []).some(a => a.endsWith('.example'))));
  const routines = loadRoutinesFile(join(collectorDir, 'routines.example.json'));
  assert.ok(routines.length >= 1);
  for (const r of routines) parseCron(r.cron);
  compileRoutines(routines);
});
