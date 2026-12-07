import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hub } from '../src/hub.mjs';

// Exercise Hub.call routing and the real service guards with a controlled agent connection.
test('jarl alias uses live role, stays machine scoped and retains service guards', async () => {
  const calls: { method: string; params: any }[] = [], audits: any[] = [];
  const coordinator = { sessionId: 'coordinator-uuid', name: 'Renamed coordinator', managed: true, state: 'idle', recipe: { role: 'jarl' } };
  let sessions: any[] = [coordinator, { ...coordinator, sessionId: 'old', state: 'ended' }, { sessionId: 'impostor', name: 'jarl', state: 'idle', managed: true, recipe: {} }];
  let adoptedAfterLookup = false;
  const conn = { status: 'online', info: { protocol: 7 }, call: async (method: string, params: any) => {
    calls.push({ method, params });
    if (method === 'sessions.list') return sessions;
    if (method === 'sessions.get') return { ...sessions.find(s => s.sessionId === params.sessionId), ...(adoptedAfterLookup ? { recipe: { role: 'jarl', adopted: true } } : {}) };
    return { ok: true, sessionId: params.sessionId };
  } };
  const hub = Object.create(Hub.prototype) as Hub;
  (hub as any).cfg = {};
  (hub as any).get = (machine: string) => { assert.equal(machine, 'worker-host'); return { conn, perms: new Map() }; };
  (hub as any).db = { kvGet: () => null, audit: (row: any) => audits.push(row) };
  hub.refresh = async () => {};
  const ctx = { actor: 'service:dispatcher', service: true };
  const original = { sessionId: 'jarl', text: 'Report' };
  assert.equal((await hub.call(ctx, 'worker-host', 'sessions.get', { sessionId: 'jarl' })).sessionId, coordinator.sessionId);
  await hub.call(ctx, 'worker-host', 'sessions.send', original);
  assert.equal(original.sessionId, 'jarl', 'do not mutate the caller request');
  assert.equal(calls.find(c => c.method === 'sessions.send')!.params.sessionId, coordinator.sessionId);
  assert.equal(audits.at(-1).sessionId, coordinator.sessionId);
  calls.length = 0;
  sessions.push({ ...coordinator, sessionId: 'second' });
  await assert.rejects(hub.call(ctx, 'worker-host', 'sessions.send', original), (e: any) => e.status === 409 && e.code === 'AMBIGUOUS');
  assert.ok(!calls.some(c => c.method === 'sessions.send'));
  sessions = sessions.filter(s => s.sessionId === 'impostor' || s.state === 'ended');
  sessions.push({ ...coordinator, managed: false }, { ...coordinator, recipe: { role: 'jarl', adopted: true } });
  await assert.rejects(hub.call(ctx, 'worker-host', 'sessions.get', original), (e: any) => e.status === 404);
  sessions = [coordinator];
  adoptedAfterLookup = true;
  await assert.rejects(hub.call(ctx, 'worker-host', 'sessions.send', original), (e: any) => e.status === 403);
  assert.ok(!calls.some(c => c.method === 'sessions.send'), 'alias cannot bypass the existing managed-session guard');
});

// 0.18.6: a Codex thread with role jarl is a coordinator for the alias; the alias asks the agent for Codex threads too
test('jarl alias finds a Codex thread with role jarl; two coordinators (Claude + Codex) are ambiguous', async () => {
  const claudeJarl = { sessionId: 'claude-jarl', managed: true, state: 'idle', recipe: { role: 'jarl' } };
  const codexJarl = { sessionId: 'codex-jarl', tool: 'codex', managed: true, state: 'idle', recipe: { tool: 'codex', role: 'jarl' } };
  let sessions: any[] = [codexJarl];
  const listParams: any[] = [];
  const conn = { status: 'online', info: { protocol: 7, features: ['codex-role'] }, call: async (method: string, params: any) => {
    if (method === 'sessions.list') { listParams.push(params); return sessions.filter(s => (params.tools || ['claude']).includes(s.tool || 'claude')); }
    if (method === 'sessions.get') return sessions.find(s => s.sessionId === params.sessionId);
    return { ok: true, sessionId: params.sessionId };
  } };
  const hub = Object.create(Hub.prototype) as Hub;
  (hub as any).cfg = {};
  (hub as any).get = () => ({ conn, perms: new Map(), sessions: [] });
  (hub as any).db = { audit: () => {}, kvGet: () => null };
  hub.refresh = async () => {};
  const ctx = { actor: 'service:dispatcher', service: true };
  assert.equal((await hub.call(ctx, 'mac', 'sessions.get', { sessionId: 'jarl' })).sessionId, 'codex-jarl');
  assert.deepEqual(listParams.at(-1).tools, ['claude', 'codex']);
  sessions = [claudeJarl, codexJarl];
  await assert.rejects(hub.call(ctx, 'mac', 'sessions.send', { sessionId: 'jarl', text: 'Report' }), (e: any) => e.status === 409 && e.code === 'AMBIGUOUS' && e.data?.sessionIds?.length === 2);
  sessions = [claudeJarl, { ...codexJarl, state: 'ended' }];
  assert.equal((await hub.call(ctx, 'mac', 'sessions.get', { sessionId: 'jarl' })).sessionId, 'claude-jarl');
});

test('a role for a Codex thread needs an agent that keeps it (feature codex-role), never dropped silently', async () => {
  const calls: string[] = [];
  const conn = { status: 'online', info: { protocol: 7, agentVersion: '0.18.5', features: ['codex-set'] }, call: async (method: string, params: any) => { calls.push(method); return { ok: true, sessionId: params.sessionId || 'new' }; } };
  const hub = Object.create(Hub.prototype) as Hub;
  (hub as any).cfg = {};
  (hub as any).get = () => ({ conn, perms: new Map(), sessions: [{ sessionId: 'cx', tool: 'codex' }, { sessionId: 'cl', tool: 'claude' }] });
  (hub as any).db = { audit: () => {}, kvGet: () => null };
  hub.refresh = async () => {};
  const ctx = { actor: 'web:test' };
  await assert.rejects(hub.call(ctx, 'mac', 'sessions.create', { recipe: { tool: 'codex', cwd: '/x', role: 'jarl' } }), (e: any) => e.status === 501 && /0\.18\.6/.test(e.message));
  await assert.rejects(hub.call(ctx, 'mac', 'sessions.set', { sessionId: 'cx', role: 'jarl' }), (e: any) => e.status === 501);
  await assert.rejects(hub.call(ctx, 'mac', 'sessions.restart', { sessionId: 'cx', changes: { role: 'jarl' }, confirm: true }), (e: any) => e.status === 501);
  assert.deepEqual(calls, []);
});
