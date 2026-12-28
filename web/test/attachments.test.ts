// Composer attachments per session (0.15.4): images survive switching sessions / pages (memory) and a reload (backend).
// Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAttStore, draftAtts, type AttBackend, type StoredAtt } from '../src/attachments.ts';

function urls() {
  let n = 0;
  const live = new Set<string>();
  return {
    live,
    createUrl: (_b: Blob) => { const u = `blob:mock/${++n}`; live.add(u); return u; },
    revokeUrl: (u: string) => { live.delete(u); },
  };
}
function memBackend(init: Record<string, StoredAtt[]> = {}, fail = false) {
  const m = new Map<string, { items: StoredAtt[]; at: number }>(Object.entries(init).map(([k, v]) => [k, { items: v, at: Date.now() }]));
  const b: AttBackend & { m: typeof m; pruned: number } = {
    m, pruned: 0,
    async get(k) { if (fail) throw new Error('no idb'); return m.get(k)?.items ?? null; },
    async put(k, items) { if (fail) throw new Error('no idb'); m.set(k, { items, at: Date.now() }); },
    async del(k) { if (fail) throw new Error('no idb'); m.delete(k); },
    async prune() { b.pruned++; if (fail) throw new Error('no idb'); },
  };
  return b;
}
const img = (s = 'x', type = 'image/png') => ({ blob: new Blob([s], { type }), mediaType: type });
const tick = () => new Promise(r => setTimeout(r, 0));

test('attachments: images stay per session key while the composer is gone (no revoke on switching)', () => {
  const u = urls();
  const st = createAttStore({ ...u });
  st.add('mac/a', [img('1'), img('2')]);
  st.add('mac/b', [img('3')]);
  assert.equal(st.get('mac/a').length, 2);
  assert.equal(st.get('mac/b').length, 1);
  // "switching" is just reading another key: nothing is revoked
  assert.equal(u.live.size, 3);
  assert.deepEqual(st.get('mac/a').map(a => a.url).every(x => u.live.has(x)), true);
  assert.equal(st.get('mac/none').length, 0);
});

test('attachments: get returns the same array until it changes; subscribers hear every change', () => {
  const st = createAttStore({ ...urls() });
  let n = 0;
  const off = st.subscribe(() => n++);
  const a0 = st.get('k');
  assert.equal(st.get('k'), a0);
  st.add('k', [img()]);
  const a1 = st.get('k');
  assert.notEqual(a1, a0);
  assert.equal(st.get('k'), a1);
  assert.equal(n, 1);
  off();
  st.add('k', [img()]);
  assert.equal(n, 1);
});

test('attachments: at most 6 images per session', () => {
  const st = createAttStore({ ...urls() });
  st.add('k', [img(), img(), img(), img()]);
  st.add('k', [img(), img(), img()]);
  assert.equal(st.get('k').length, 6);
  assert.equal(st.add('k', [img()]).length, 6);
});

test('attachments: remove revokes only that image', () => {
  const u = urls();
  const st = createAttStore({ ...u });
  const [a, b] = st.add('k', [img('1'), img('2')]);
  st.remove('k', a.id);
  assert.deepEqual(st.get('k').map(x => x.id), [b.id]);
  assert.equal(u.live.has(a.url), false);
  assert.equal(u.live.has(b.url), true);
  st.remove('k', 9999); // unknown id: no-op
  assert.equal(st.get('k').length, 1);
});

test('attachments: a successful send takes the images out and releases their URLs', () => {
  const u = urls();
  const st = createAttStore({ ...u });
  st.add('k', [img('1'), img('2')]);
  const sent = st.take('k');
  assert.equal(sent.length, 2);
  assert.equal(st.get('k').length, 0);
  assert.equal(sent.every(a => u.live.has(a.url)), true, 'URLs stay valid while uploading');
  st.release(sent);
  assert.equal(u.live.size, 0);
});

test('attachments: a failed send restores the images in front of ones added meanwhile, to the same session', () => {
  const u = urls();
  const st = createAttStore({ ...u });
  const before = st.add('mac/a', [img('1')]);
  const taken = st.take('mac/a');
  st.add('mac/a', [img('new')]); // pasted while the send was running
  st.add('mac/b', [img('other')]); // the user switched to another session meanwhile
  st.restore('mac/a', taken);
  assert.deepEqual(st.get('mac/a').map(a => a.id).slice(0, 1), before.map(a => a.id));
  assert.equal(st.get('mac/a').length, 2);
  assert.equal(st.get('mac/b').length, 1);
  assert.equal(taken.every(a => u.live.has(a.url)), true);
  // restoring twice does not duplicate
  st.restore('mac/a', taken);
  assert.equal(st.get('mac/a').length, 2);
});

test('attachments: images of a message on its way leave the box and stay stored until the send is acknowledged', async () => {
  const u = urls();
  const be = memBackend();
  const st = createAttStore({ ...u, backend: be });
  await st.hydrate('k');
  const [one, two] = st.add('k', [img('1'), img('2')]);
  await tick(); await tick();
  let calls = 0;
  st.subscribe(() => { calls++; });
  st.mark('k', [one.id, two.id], true);
  assert.equal(calls, 1, 'the box is told');
  assert.equal(draftAtts(st.get('k')).length, 0, 'nothing in the box');
  assert.equal(st.get('k').length, 2, 'still in the store');
  assert.equal(be.m.get('k')?.items.length, 2, 'and in the stored copy: a reload during the send keeps them');
  assert.equal(u.live.size, 2, 'URLs stay valid');
  const pasted = st.add('k', [img('3')]).at(-1)!; // pasted while the send runs: the next message's image
  assert.deepEqual(draftAtts(st.get('k')).map(a => a.id), [pasted.id]);
  st.mark('k', [one.id, two.id], true);
  assert.equal(calls, 2, 'marking twice changes nothing');
  // acknowledged: the sent images go, the one pasted meanwhile stays
  st.remove('k', one.id); st.remove('k', two.id);
  assert.deepEqual(st.get('k').map(a => a.id), [pasted.id]);
  assert.equal(u.live.size, 1);
  await tick(); await tick();
  assert.equal(be.m.get('k')?.items.length, 1);
});

test('attachments: a refused send shows its images in the box again, in their place', () => {
  const st = createAttStore({ ...urls() });
  const [one] = st.add('k', [img('1')]);
  st.mark('k', [one.id], true);
  const [, later] = st.add('k', [img('2')]);
  st.mark('k', [one.id], false);
  assert.deepEqual(draftAtts(st.get('k')).map(a => a.id), [one.id, later.id]);
  const same = st.get('k');
  assert.equal(draftAtts(same), same, 'no copy when nothing is on its way');
  assert.equal(st.mark('k', [999], true), same, 'an unknown id changes nothing');
});

test('attachments: the backend keeps a copy and a new page load (store) hydrates it', async () => {
  const be = memBackend();
  const st = createAttStore({ ...urls(), backend: be });
  await st.hydrate('k');
  st.add('k', [img('1', 'image/png'), img('2', 'image/jpeg')]);
  await tick(); await tick();
  assert.deepEqual(be.m.get('k')?.items.map(x => x.mediaType), ['image/png', 'image/jpeg']);
  // "reload": a fresh store over the same backend
  const st2 = createAttStore({ ...urls(), backend: be });
  assert.equal(st2.get('k').length, 0);
  const got = await st2.hydrate('k');
  assert.equal(got.length, 2);
  assert.equal(st2.get('k').length, 2);
  assert.equal(await (st2.get('k')[0].blob).text(), '1');
  // sending clears the copy
  st2.release(st2.take('k'));
  await tick(); await tick();
  assert.equal(be.m.has('k'), false);
  assert.equal(be.pruned, 2, 'each page load prunes once');
});

test('attachments: images added before the stored copy is read are merged after it, never overwrite it', async () => {
  const be = memBackend({ k: [img('old').blob].map(b => ({ blob: b, mediaType: 'image/png' })) });
  const st = createAttStore({ ...urls(), backend: be });
  const h = st.hydrate('k');
  st.add('k', [img('new')]); // pasted before IndexedDB answered
  await h;
  await tick(); await tick();
  const texts = await Promise.all(st.get('k').map(a => a.blob.text()));
  assert.deepEqual(texts, ['old', 'new']);
  assert.equal(be.m.get('k')?.items.length, 2);
  // hydrating again does not duplicate
  await st.hydrate('k');
  assert.equal(st.get('k').length, 2);
});

test('attachments: a broken backend is ignored (memory only)', async () => {
  const st = createAttStore({ ...urls(), backend: memBackend({}, true) });
  await st.hydrate('k');
  st.add('k', [img()]);
  await tick();
  assert.equal(st.get('k').length, 1);
  st.remove('k', st.get('k')[0].id);
  await tick();
  assert.equal(st.get('k').length, 0);
});
