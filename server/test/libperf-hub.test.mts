// Library speed (0.23.3, contract C1 section 3) on a realistic synthetic setup (libperf-fixture.mts) with two REAL
// agents: warm reads of the library view and the pending list stay under a generous bound, a bindings write answers
// with a correct view in about a second, and every way a cached part is noticed to be out of date works: a write
// through the hub, an armory file edited by hand, ?fresh=1, a project folder changed by hand or through the hub, the
// lifetime of a cached part, and a deploy that never acts on an older pending list. LONGHALL_LIBPERF_REPORT=1 prints
// the timings per agent method (also with 40 ms added to every agent call). Needs `npm run build` in agent/.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setupPerf, Perf, sleep, put, skillMd, pidOf } from './libperf-fixture.mjs';
import { ArmoryService } from '../src/armory/armorysvc.mjs';

let P: Perf;
const report = process.env.LONGHALL_LIBPERF_REPORT === '1';
/** generous bounds for a loaded test machine (the targets are 300 ms warm and 1 s for a write) */
const WARM_MAX = 900, WRITE_MAX = 2500;
before(async () => { P = await setupPerf(); }, { timeout: 180000 } as any);
after(async () => { await P?.teardown(); });

async function timed<T>(label: string, f: () => Promise<T>): Promise<{ ms: number; r: T }> {
  P.resetCalls();
  const t0 = performance.now();
  const r = await f();
  const ms = performance.now() - t0;
  if (report) {
    const per = [...P.calls].sort((a, b) => b[1].ms - a[1].ms).map(([m, c]) => `${m} x${c.n} ${c.ms.toFixed(0)}ms`).join(', ');
    console.log(`[libperf] ${label}: ${ms.toFixed(0)} ms (${per})`);
  }
  return { ms, r };
}
/** past the window in which a confirmed armory tree is used without asking its agent */
const pastCheck = () => sleep(ArmoryService.CHECK_MS + 100);
const lib = (fresh = false) => P.J(`/api/armory/library${fresh ? '?fresh=1' : ''}`);
const pending = (fresh = false) => P.J(`/api/armory/library/pending${fresh ? '?fresh=1' : ''}`);
const skill = (l: any, name: string) => l.sections.find((s: any) => s.id === 'me').skills.find((s: any) => s.name === name);
const toggle = async (name: string, machine: string) => {
  const l = await lib();
  const on = !l.bindings.some((b: any) => b.item.name === name && b.target.type === 'all' && b.machines.includes(machine));
  return { on, w: await P.J('/api/armory/library/bindings', { expectHash: l.bindingsFile.hash, ops: [{ op: 'set', item: { section: 'me', kind: 'skill', name }, target: { type: 'all' }, machine, on }] }) };
};

test('warm reads of the library view and the pending list, a bindings write with its view', { timeout: 180000 }, async () => {
  for (const lat of report ? [0, 40] : [0]) {
    P.latency.alpha = lat; P.latency.beta = lat;
    if (report) console.log(`[libperf] latency per agent call: ${lat} ms`);
    await timed('library fresh', () => lib(true));
    await timed('pending fresh', () => pending(true));
    const warmLib: number[] = [], warmPending: number[] = [];
    for (let i = 0; i < 3; i++) {
      await pastCheck();
      warmLib.push((await timed('library warm (armories checked)', () => lib())).ms);
      warmPending.push((await timed('pending warm', () => pending())).ms);
    }
    const w = await timed('bindings write (with its library view)', () => toggle('skill-20', 'beta'));
    await timed('pending after the write', () => pending());
    await pastCheck();
    await timed('library warm after the write', () => lib());
    if (lat === 0) {
      assert.ok(Math.min(...warmLib) < WARM_MAX, `warm library read: ${warmLib.map(x => x.toFixed(0)).join(', ')} ms`);
      assert.ok(Math.min(...warmPending) < WARM_MAX, `warm pending read: ${warmPending.map(x => x.toFixed(0)).join(', ')} ms`);
      assert.ok(w.ms < WRITE_MAX, `bindings write: ${w.ms.toFixed(0)} ms`);
    }
  }
  P.latency.alpha = 0; P.latency.beta = 0;
});

test('cachedAt: the age of the oldest part; the response shapes are otherwise the same', async () => {
  const t0 = Date.now();
  const l = await lib(true);
  assert.ok(Date.parse(l.cachedAt) >= t0 - 50, `fresh: ${l.cachedAt}`);
  for (const k of ['sections', 'bindings', 'inProjects', 'bindingsFile', 'projectPlaces', 'check', 'nodes']) assert.ok(k in l, k);
  await sleep(300);
  const w = await lib();
  assert.ok(Date.parse(w.cachedAt) <= Date.parse(l.cachedAt) + 50, 'a warm read reports when its cached parts were read');
  const p = await pending();
  assert.ok(typeof p.cachedAt === 'string' && typeof p.hash === 'string');
});

test('a write through the hub: the view it returns and the next reads show it at once', async () => {
  const before = await pending();
  const { on, w } = await toggle('skill-21', 'beta');
  const rec = w.library.bindings.find((b: any) => b.item.name === 'skill-21' && b.target.type === 'all');
  assert.equal(!!rec?.machines.includes('beta'), on, 'the returned view has the new binding');
  assert.equal(w.library.bindingsFile.hash, w.hash);
  const after = await pending();
  assert.notEqual(after.hash, before.hash);
  const it = after.items.filter((i: any) => i.node === 'beta' && i.libraryKey === 'skill:me/skill-21');
  assert.ok(it.length > 0 && it.every((i: any) => i.action === (on ? 'create' : 'remove')), JSON.stringify(it));
  // and back
  const again = await toggle('skill-21', 'beta');
  assert.equal(again.on, !on);
  assert.equal((await pending()).hash, before.hash);
});

test('an armory file edited by hand: seen at the next read after the check window, at once with fresh=1', async () => {
  const f = join(P.personal, 'skills', 'skill-03', 'SKILL.md');
  const old = readFileSync(f, 'utf8');
  const h0 = skill(await lib(true), 'skill-03').hash;
  const p0 = await pending();
  try {
    writeFileSync(f, old + '\nEdited by hand.\n');
    assert.notEqual(skill(await lib(true), 'skill-03').hash, h0, 'fresh=1 reads it at once');
    writeFileSync(f, old + '\nEdited again.\n');
    await pastCheck();
    const h2 = skill(await lib(), 'skill-03').hash;
    assert.ok(h2 !== h0, 'the fingerprint shows the change at the next read');
    assert.notEqual((await pending()).hash, p0.hash, 'the pending list follows the armory');
    // a new file and a removed one (a delta answer from the agent)
    put(join(P.personal, 'skills', 'skill-03', 'extra.md'), '# Extra\n');
    await pastCheck();
    const withExtra = skill(await lib(), 'skill-03');
    assert.equal(withExtra.files, 21);
    rmSync(join(P.personal, 'skills', 'skill-03', 'extra.md'));
    await pastCheck();
    assert.equal(skill(await lib(), 'skill-03').files, 20);
  } finally { writeFileSync(f, old); }
  await pastCheck();
  assert.equal(skill(await lib(), 'skill-03').hash, h0);
});

test('a project folder changed by hand: at once with fresh=1, else after the lifetime; through the hub at once', async () => {
  const app = P.checkout('beta', 'app');
  const copiesOf = (l: any) => skill(l, 'skill-07').copies.filter((c: any) => c.node === 'beta' && c.projectId === pidOf('app'));
  assert.deepEqual(copiesOf(await lib(true)), []);
  put(join(app, '.claude', 'skills', 'skill-07', 'SKILL.md'), skillMd('skill-07', 'hand-made'));
  assert.deepEqual(copiesOf(await lib()), [], 'a warm read serves the project folders read before');
  const c = copiesOf(await lib(true));
  assert.deepEqual(c.map((x: any) => [x.dir, x.state, x.tracked, x.link]), [['claude', 'differs', false, false]], 'fresh=1 reads them now');
  // the lifetime: a shorter one for the test (30 s in use)
  rmSync(join(app, '.claude', 'skills', 'skill-07'), { recursive: true });
  const cache = (P.srv as any).projectSkills.cache;
  const ttl = cache.ttlMs;
  try {
    cache.ttlMs = 50;
    await sleep(100);
    await lib(); // starts the refresh; serves the older value when the refresh takes longer than the budget
    await sleep(500);
    assert.deepEqual(copiesOf(await lib()), [], 'read again after its lifetime');
  } finally { cache.ttlMs = ttl; }
  // through the hub: the next read shows it
  await P.J('/api/armory/project-skills/save', { project: pidOf('app'), node: 'beta', skill: 'skill-07', content: readFileSync(join(P.personal, 'skills', 'skill-07', 'SKILL.md'), 'utf8') });
  assert.deepEqual(copiesOf(await lib()).map((x: any) => x.state), ['same']);
  await P.J('/api/armory/project-skills/remove', { project: pidOf('app'), node: 'beta', skill: 'skill-07', confirm: true });
  assert.deepEqual(copiesOf(await lib()), []);
});

test('a deploy never acts on an older pending list: a change on the machine makes it stale', async () => {
  const p0 = await pending(true);
  // what was deployed to beta changes by hand after the list was read
  const d = await P.J('/api/armory/library/deploy', { confirm: true, expectHash: p0.hash });
  assert.ok(d.ok, JSON.stringify(d.results.map((r: any) => r.error)));
  const p1 = await pending();
  assert.equal(p1.count, 0, 'deployed: nothing waits (the deploy dropped the cached previews)');
  const sk = join(P.nodes.beta.home, '.claude', 'skills', 'skill-01');
  assert.ok(existsSync(sk));
  rmSync(sk, { recursive: true });
  assert.equal((await pending()).hash, p1.hash, 'the cached list does not know it yet');
  const e = await P.req('/api/armory/library/deploy', { confirm: true, expectHash: p1.hash });
  assert.equal(e.status, 409);
  assert.equal(e.j.error.code, 'STALE');
  const p2 = await pending(true);
  assert.ok(p2.items.some((i: any) => i.node === 'beta' && i.libraryKey === 'skill:me/skill-01'), 'fresh=1 shows the missing skill');
  const d2 = await P.J('/api/armory/library/deploy', { confirm: true, expectHash: p2.hash });
  assert.ok(d2.ok);
  assert.ok(existsSync(sk));
});

test('concurrent identical reads share one computation', async () => {
  await pastCheck();
  P.resetCalls();
  const rs = await Promise.all([lib(true), lib(true), lib(true)]);
  assert.equal(new Set(rs.map(r => r.cachedAt)).size, 1);
  assert.equal(P.calls.get('armory.fs.tree')?.n, 2, 'each armory read once');
});
