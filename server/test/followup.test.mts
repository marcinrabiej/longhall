import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mobileFixture, MOBILE_TEST_TOKEN } from './mobile-fixture.mjs';
import { HttpError } from '../src/hub.mjs';

test('busy Antigravity follow-ups: hub FIFO, dialogs independent, once-only delivery, no read-only writes', async () => {
  const f = await mobileFixture();
  try {
    f.fa.perms = [];
    const s = f.fa.sessions[0];
    Object.assign(s, { tool: 'antigravity', writable: true, state: 'working' });
    const sent: string[] = [];
    f.fa.handlers['sessions.send'] = p => { sent.push(p.text); return { ok: true }; };
    const post = async (body: any) => {
      const r = await fetch(`${f.base}/api/machines/test-node/sessions/${s.sessionId}/send`, { method: 'POST', headers: { authorization: `Bearer ${MOBILE_TEST_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() as any };
    };
    const q1 = await post({ text: 'first follow-up', queue: true, queueUntilIdle: true, force: true });
    const q2 = await post({ text: 'second follow-up', queue: true, queueUntilIdle: true });
    assert.equal(q1.body.queued, true, JSON.stringify(q1));
    assert.equal(q2.body.position, 2);
    assert.equal(f.db.inboxGet(q1.body.inboxId).force, false, 'never force a terminal injection');
    await f.srv.inbox.sweep();
    assert.deepEqual(sent, []);
    s.state = 'permission'; s.dialog = { kind: 'question' };
    await f.srv.inbox.sweep();
    assert.deepEqual(sent, []);
    s.state = 'idle'; delete s.dialog;
    await f.srv.inbox.sweep(); await f.srv.inbox.sweep(); await f.srv.inbox.sweep();
    assert.deepEqual(sent, ['first follow-up', 'second follow-up']);
    assert.equal((await post({ text: 'idle follow-up', queue: true, queueUntilIdle: true })).body.queued, undefined);
    assert.deepEqual(sent, ['first follow-up', 'second follow-up', 'idle follow-up']);
    s.writable = false;
    assert.equal((await post({ text: 'blocked', queue: true, queueUntilIdle: true })).status, 403);
    s.writable = true; s.recipe.adopted = true;
    assert.equal((await post({ text: 'blocked', queue: true, queueUntilIdle: true })).status, 403);
    s.recipe.adopted = false; s.managed = false;
    assert.equal((await post({ text: 'blocked', queue: true, queueUntilIdle: true, confirm: true })).status, 403);
    assert.equal(sent.length, 3);
    s.managed = true;
    // The turn can start after sessions.get: a definitive pre-paste STATE refusal is safely queued.
    const race = await f.srv.inbox.send({ kind: 'web', id: 'test' }, { actor: 'web:test', service: false }, 'test-node', s.sessionId,
      { text: 'race follow-up', queue: true, queueUntilIdle: true }, async () => { throw new HttpError(409, 'STATE', 'working', { state: 'working' }); });
    assert.equal(race.queued, true);
    // Unknown failures must never be turned into a retry.
    await f.srv.inbox.sweep();
    await assert.rejects(f.srv.inbox.send({ kind: 'web', id: 'test' }, { actor: 'web:test', service: false }, 'test-node', s.sessionId,
      { text: 'unknown outcome', queue: true, queueUntilIdle: true }, async () => { throw new HttpError(504, 'TIMEOUT', 'unknown'); }), /unknown/);
    assert.equal(f.db.inboxList('test-node', s.sessionId).filter(x => x.text === 'unknown outcome').length, 0);
  } finally { await f.close(); }
});


test('Codex image-only follow-up survives the inbox, respects old agents and read-only threads', async () => {
  const f = await mobileFixture();
  try {
    f.fa.perms = [];
    const s = f.fa.sessions[0];
    Object.assign(s, { tool: 'codex', writable: true, state: 'permission', dialog: { kind: 'permission' } });
    const info = f.hub.get('test-node').conn.info!;
    info.features = [...(info.features || []), 'codex-images'];
    const sent: any[] = [];
    f.fa.handlers['sessions.send'] = p => {
      if (s.dialog) throw Object.assign(new Error('Waiting for decision'), { code: -32011 });
      sent.push(p); return { ok: true, steered: true };
    };
    const post = async (body: any) => {
      const r = await fetch(`${f.base}/api/machines/test-node/sessions/${s.sessionId}/send`, { method: 'POST', headers: { authorization: `Bearer ${MOBILE_TEST_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() as any };
    };
    const images = ['/synthetic/uploads/image.png'];
    const q = await post({ text: '', images, force: true, queue: true });
    assert.equal(q.body.queued, true, JSON.stringify(q));
    assert.deepEqual(f.db.inboxGet(q.body.inboxId).images, images);
    await f.srv.inbox.sweep(); assert.equal(sent.length, 0);
    delete s.dialog; s.state = 'working';
    await f.srv.inbox.sweep(); await f.srv.inbox.sweep();
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].images, images); assert.equal(sent[0].text, '');
    info.features = info.features.filter((x: string) => x !== 'codex-images');
    assert.equal((await post({ text: '', images, queue: true })).status, 501);
    info.features.push('codex-images'); s.writable = false;
    assert.equal((await post({ text: '', images, queue: true })).status, 403);
    assert.equal(sent.length, 1);
  } finally { await f.close(); }
});

test('0.25.8: a phone sends like the panel - Claude mid-turn, Antigravity after the turn or step, a decision queues; it withdraws only its own messages', async () => {
  const f = await mobileFixture();
  try {
    f.fa.perms = [];
    const s = f.fa.sessions[0];
    const sent: { text: string; force: boolean }[] = [];
    f.fa.handlers['sessions.send'] = p => {
      if ((s.state === 'working' && !p.force) || s.state === 'permission') throw Object.assign(new Error(`session is ${s.state} - not injecting mid-turn (use force)`), { code: -32001 });
      sent.push({ text: p.text, force: !!p.force }); return { ok: true };
    };
    const req = async (path: string, token: string, body?: any) => {
      const r = await fetch(f.base + path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, body: await r.json() as any };
    };
    const g = (await req('/api/devices/pairing', MOBILE_TEST_TOKEN, { readonly: false })).body;
    const phone = (await req('/api/devices/exchange', '', { code: g.code, name: 'Test phone' })).body.token as string;
    const send = (text: string, extra: any = {}) => req(`/api/machines/test-node/sessions/${s.sessionId}/send`, phone, { text, confirm: true, ...extra });

    // Claude Code working: the message joins the turn (force chosen by the hub, not by the phone)
    s.state = 'working';
    assert.equal((await send('during the turn')).status, 200);
    assert.deepEqual(sent.at(-1), { text: 'during the turn', force: true });
    // a decision open: the message waits in the inbox, then goes once the session is free
    s.state = 'permission';
    const q = await send('after the decision', { force: true });
    assert.equal(q.body.queued, true, JSON.stringify(q));
    const inbox = await req(`/api/machines/test-node/sessions/${s.sessionId}/inbox`, phone);
    assert.equal(inbox.status, 200);
    assert.deepEqual(inbox.body.messages.map((m: any) => [m.text, m.status]), [['after the decision', 'queued']]);
    // the phone withdraws its own waiting message, never one from someone else
    const other = await req(`/api/machines/test-node/sessions/${s.sessionId}/send`, MOBILE_TEST_TOKEN, { text: 'from the panel', queue: true });
    assert.equal(other.body.queued, true);
    assert.equal((await req(`/api/inbox/${other.body.inboxId}/cancel`, phone, {})).status, 404);
    assert.equal((await req(`/api/inbox/${q.body.inboxId}/cancel`, phone, {})).status, 200);
    await req(`/api/inbox/${other.body.inboxId}/cancel`, MOBILE_TEST_TOKEN, {});
    s.state = 'idle';
    await f.srv.inbox.sweep();
    assert.equal(sent.filter(x => x.text === 'after the decision').length, 0, 'withdrawn');

    // Antigravity (Longhall session) working: after the turn, or after the current step on agents with agy-steer
    Object.assign(s, { tool: 'antigravity', writable: true, managed: true, state: 'working' });
    const a = await send('agy follow-up');
    assert.equal(a.body.queued, true);
    assert.equal(f.db.inboxGet(a.body.inboxId).force, false);
    s.state = 'idle';
    await f.srv.inbox.sweep();
    assert.deepEqual(sent.at(-1), { text: 'agy follow-up', force: false });
    f.hub.machines.get('test-node')!.conn.info = { ...(f.hub.machines.get('test-node')!.conn.info || {}), features: ['agy-steer'] };
    s.state = 'working';
    assert.equal((await send('agy steer')).status, 200);
    assert.deepEqual(sent.at(-1), { text: 'agy steer', force: true });
  } finally { await f.close(); }
});
