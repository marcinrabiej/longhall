// 0.26.18: plan limits for sessions and their threshold alerts (team MCP).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Db } from '../src/db.mjs';
import { LimitAlerts, accountLimits, resolveLimit } from '../src/limitalerts.mjs';

const L = (o: any) => ({ provider: 'anthropic', account: null, tool: 'claude', limitId: 'anthropic:week:all', label: 'Current week (all models)', group: null, models: [], window: { minutes: 10080, kind: 'week' }, plan: 'max', order: 1, usedPct: 10, resetsAt: '2026-12-10T08:00:00.000Z', state: 'ok', value: null, fresh: null, ageSec: 5, stale: false, readings: 1, machines: ['mac'], last: null, ...o });

test('account limits: own profile only; of the machine\'s own accounts the one read on the session\'s machine', () => {
  const all: any[] = [
    L({}), L({ account: 'profile:work', usedPct: 60 }),
    L({ provider: 'openai', tool: 'codex', limitId: 'openai:codex:primary', label: 'Codex', window: { minutes: 10080, kind: 'week' }, account: null, usedPct: 40, machines: ['mac'] }),
    L({ provider: 'openai', tool: 'codex', limitId: 'openai:codex:primary', label: 'Codex', window: { minutes: 10080, kind: 'week' }, account: 'e98a', usedPct: 70, machines: ['claude-remote'] }),
  ];
  assert.deepEqual(accountLimits(all, 'default', 'mac').map(l => [l.limitId, l.usedPct]), [['anthropic:week:all', 10], ['openai:codex:primary', 40]]);
  assert.deepEqual(accountLimits(all, 'default', 'claude-remote').map(l => [l.limitId, l.usedPct]), [['anthropic:week:all', 10], ['openai:codex:primary', 70]]);
  assert.deepEqual(accountLimits(all, 'work', 'mac').map(l => [l.limitId, l.usedPct]), [['anthropic:week:all', 60]]);
  assert.deepEqual(accountLimits(all, 'nobody', 'mac'), []);
});

test('short limit names: 5h, week, codex, a model', () => {
  const ls: any[] = [
    L({}), L({ limitId: 'anthropic:week:fable', models: ['Fable'] }),
    L({ limitId: 'anthropic:5h', label: 'Current session', window: { minutes: 300, kind: '5h' } }),
    L({ provider: 'openai', limitId: 'openai:codex:primary', label: 'Codex' }),
  ];
  assert.equal(resolveLimit('week', ls)?.limitId, 'anthropic:week:all');
  assert.equal(resolveLimit('Fable', ls)?.limitId, 'anthropic:week:fable');
  assert.equal(resolveLimit('week:fable', ls)?.limitId, 'anthropic:week:fable');
  assert.equal(resolveLimit('5h', ls)?.limitId, 'anthropic:5h');
  assert.equal(resolveLimit('codex', ls)?.limitId, 'openai:codex:primary');
  assert.equal(resolveLimit('anthropic:week:fable', ls)?.limitId, 'anthropic:week:fable');
  assert.equal(resolveLimit('opus', ls), null);
});

test('alerts: one message at the threshold; a profile\'s own limit; dropped when the session ended; offline machine waits', async () => {
  const db = new Db(':memory:');
  let lims: any[] = [L({ limitId: 'anthropic:week:fable', models: ['Fable'], usedPct: 10 }), L({ account: 'profile:work', limitId: 'anthropic:week:fable', models: ['Fable'], usedPct: 10 })];
  const machines: Record<string, any> = { mac: { online: true, sessions: [{ sessionId: 's1', state: 'working' }, { sessionId: 's2', state: 'idle' }] } };
  const sent: any[] = [];
  const al = new LimitAlerts({ db, all: () => lims, sessions: m => machines[m] || null, send: async (machine, sessionId, text) => { sent.push({ machine, sessionId, text }); } });
  const me = (sid: string, profile?: string) => ({ machine: 'mac', s: { sessionId: sid, profile } });
  const a1 = al.add(me('s1', 'work'), { limit: 'fable', pct: 30 });
  assert.equal(a1.alert.profile, 'work', 'the session\'s own profile by default');
  assert.equal(al.add(me('s1', 'work'), { limit: 'fable', pct: 30 }).note, 'already subscribed');
  al.add(me('s2'), { limit: 'fable', pct: 30 });
  assert.throws(() => al.add(me('s2'), { limit: 'fable', pct: 30, machine: 'nowhere' }), /unknown machine/);
  // the owner's account reaches 35%: only the default-profile session hears it
  lims = [L({ limitId: 'anthropic:week:fable', models: ['Fable'], usedPct: 35 }), lims[1]];
  await al.tick();
  assert.deepEqual(sent.map(s => s.sessionId), ['s2']);
  assert.match(sent[0].text, /^\[Longhall limit alert [0-9a-f]{8}\] Claude · Weekly · Fable \(profile default\): 35% used - your threshold was 30%/);
  await al.tick();
  assert.equal(sent.length, 1, 'once');
  // the machine is offline: kept; back online with the session ended: dropped, nothing sent
  machines.mac.online = false;
  lims = [lims[0], L({ account: 'profile:work', limitId: 'anthropic:week:fable', models: ['Fable'], usedPct: 90 })];
  await al.tick();
  assert.equal(al.list().length, 1);
  machines.mac = { online: true, sessions: [{ sessionId: 's1', state: 'ended' }] };
  await al.tick();
  assert.equal(sent.length, 1);
  assert.deepEqual(al.list(), []);
  // cancel: own alerts only
  const a3 = al.add(me('s1', 'work'), { limit: 'fable', pct: 95 });
  assert.throws(() => al.cancel(me('s2'), { id: a3.alert.id }), /no alert/);
  assert.deepEqual(al.cancel(me('s1'), { all: true }).cancelled, [a3.alert.id]);
  db.close();
});
