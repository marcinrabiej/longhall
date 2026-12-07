// Session IDs and reset readings below are synthetic fixtures.
// Plan limits on the usage page (0.13.0): ages, reset times in a given time zone, sources, fading, groups, probe line.
// Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageText, resetText, viewerTimeZone, LIMITS_TZ, sourceText, isFaded, groupLimits, titleCase, probeText, windowText, limitOptions, limitLabel, groupName } from '../src/limits.ts';
import type { PlanLimit } from '../src/types.ts';

const NOW = Date.parse('2026-11-03T12:00:00Z');
const L = (o: Partial<PlanLimit>): PlanLimit => ({ provider: 'google', account: 'me@x', tool: 'antigravity', limitId: 'google:gemini-models:week', label: 'Weekly Limit', group: 'GEMINI MODELS', models: ['Gemini Flash', 'Gemini Pro'], window: { minutes: 10080, kind: 'week' }, plan: null, order: 0, usedPct: 0, resetsAt: null, state: 'ok', value: null, fresh: { at: new Date(NOW - 3 * 60e3).toISOString(), source: { kind: 'probe', machine: 'hub' } }, ageSec: 180, stale: false, readings: 1, machines: ['hub'], last: null, ...o });

test('ageText, resetText (explicit zone, DST), windowText', () => {
  assert.equal(ageText(new Date(NOW - 20e3).toISOString(), NOW), 'now');
  assert.equal(ageText(new Date(NOW - 3 * 60e3).toISOString(), NOW), '3 min ago');
  assert.equal(ageText(new Date(NOW - 2 * 3600e3).toISOString(), NOW), '2 h ago');
  assert.equal(ageText(new Date(NOW - 4 * 86400e3).toISOString(), NOW), '4 d ago');
  assert.equal(ageText(null, NOW), '');
  assert.equal(resetText('2024-11-09T10:00:00.000Z', 'Europe/Berlin'), 'Sat 09 Nov 11:00');
  assert.equal(resetText('2026-07-01T19:00:00.000Z', 'Europe/Berlin'), 'Wed 01 Jul 21:00');
  assert.equal(resetText('2024-11-09T10:00:00.000Z', 'UTC'), 'Sat 09 Nov 10:00');
  assert.equal(resetText('2024-11-09T10:00:00.000Z', 'America/New_York'), 'Sat 09 Nov 05:00');
  assert.equal(resetText(null), '');
  assert.equal(windowText({ minutes: 300, kind: '5h' }), '5 h');
  assert.equal(windowText({ minutes: 1440, kind: 'other' }), '1440 min');
});

test('resetText defaults to the viewer\'s own time zone, UTC when it cannot be read', () => {
  assert.equal(LIMITS_TZ, viewerTimeZone());
  assert.equal(LIMITS_TZ, Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
  assert.equal(resetText('2024-11-09T10:00:00.000Z'), resetText('2024-11-09T10:00:00.000Z', LIMITS_TZ));
  const orig = Intl.DateTimeFormat.prototype.resolvedOptions;
  try {
    Intl.DateTimeFormat.prototype.resolvedOptions = function () { return { ...orig.call(this), timeZone: undefined as any }; };
    assert.equal(viewerTimeZone(), 'UTC');
    Intl.DateTimeFormat.prototype.resolvedOptions = function () { throw new Error('no Intl'); };
    assert.equal(viewerTimeZone(), 'UTC');
  } finally { Intl.DateTimeFormat.prototype.resolvedOptions = orig; }
});

test('sourceText, isFaded after 30 minutes or without a current value', () => {
  assert.equal(sourceText({ kind: 'probe', machine: 'hub' }), 'probe · hub');
  assert.equal(sourceText({ kind: 'statusline', machine: 'mac', sessionId: '11111111-1111-4111-8111-111111111111' }), 'statusline · mac · session 11111111');
  assert.equal(sourceText({ kind: 'codex-rollout', machine: 'mac' }), 'Codex rollout · mac');
  assert.equal(isFaded(L({}), NOW), false);
  assert.equal(isFaded(L({ fresh: { at: new Date(NOW - 31 * 60e3).toISOString(), source: { kind: 'probe', machine: 'h' } } }), NOW), true);
  assert.equal(isFaded(L({ fresh: null, usedPct: null, state: 'expired' }), NOW), true);
});

test('groupLimits keeps the provider order and collects models; titleCase for all-caps headers; limit options', () => {
  const gs = groupLimits([L({}), L({ limitId: 'google:gemini-models:5h', label: 'Five Hour Limit', window: { minutes: 300, kind: '5h' } }), L({ limitId: 'google:gemini-4-argon:week', group: 'GEMINI 4 ARGON', models: [] })]);
  assert.deepEqual(gs.map(g => [g.group, g.limits.length, g.models.join(',')]), [['GEMINI MODELS', 2, 'Gemini Flash,Gemini Pro'], ['GEMINI 4 ARGON', 1, '']]);
  assert.equal(titleCase('CLAUDE AND GPT MODELS'), 'Claude And GPT Models');
  assert.equal(titleCase('Current week (Fable)'), 'Current week (Fable)');
  const opts = limitOptions([{ label: 'Google', limits: [L({})] }, { label: 'Anthropic', limits: [L({ provider: 'anthropic', limitId: 'anthropic:week:all', label: 'Current week (all models)', group: null })] }], 'anthropic:week:all');
  assert.deepEqual(opts.map(o => o.id), ['anthropic:week:all', 'google:gemini-models:week']);
  assert.equal(opts[1].label, 'Google: Gemini models · week');
});

test('limit labels (0.14.0): the group names the limit, the window follows; ungrouped labels stay', () => {
  assert.equal(groupName('GEMINI MODELS'), 'Gemini models');
  assert.equal(groupName('CLAUDE AND GPT MODELS'), 'Claude and GPT');
  assert.equal(groupName('GEMINI 4 ARGON'), 'Gemini 4 Argon');
  assert.equal(groupName('Mixed Case Group'), 'Mixed Case Group');
  assert.equal(limitLabel(L({ label: 'Five Hour Limit', window: { minutes: 300, kind: '5h' } })), 'Gemini models · 5 h');
  assert.equal(limitLabel(L({ label: 'Weekly Limit', group: 'CLAUDE AND GPT MODELS' })), 'Claude and GPT · week');
  assert.equal(limitLabel(L({ label: 'Gemini 4 Argon Weekly Limit', group: 'GEMINI 4 ARGON' })), 'Gemini 4 Argon · week');
  assert.equal(limitLabel(L({ label: 'Image Models Daily Limit', group: 'IMAGE MODELS', window: { minutes: null, kind: 'other' } })), 'Image models · daily');
  assert.equal(limitLabel(L({ provider: 'anthropic', label: 'Current week (all models)', group: null })), 'Current week (all models)');
});

test('probeText: running, ok, unavailable, failure with the last good reading', () => {
  const p = { provider: 'anthropic', machine: 'hub', enabled: true, running: false, status: 'ok', error: null, lastRunAt: new Date(NOW - 3 * 60e3).toISOString(), lastOkAt: null, nextAllowedAt: null, why: 'schedule' };
  assert.deepEqual(probeText(p, NOW), { text: 'probed 3 min ago on hub', warn: false });
  assert.equal(probeText({ ...p, running: true }, NOW).text, 'probing on hub…');
  assert.equal(probeText({ ...p, enabled: false, machine: null }, NOW).text, 'no probe machine');
  const f = probeText({ ...p, status: 'error', error: 'parse: no "Current week"', lastOkAt: new Date(NOW - 40 * 60e3).toISOString() }, NOW);
  assert.equal(f.warn, true);
  assert.match(f.text, /probe error 3 min ago on hub: parse: no "Current week" - showing the last good reading \(40 min ago\)/);
  assert.equal(probeText({ ...p, status: 'unavailable', error: 'agy not installed' }, NOW).warn, false);
});

test('limitsOfSessionAccount (0.24.3): a profile session sees only its account, the default session all but profiles', async () => {
  const { limitsOfSessionAccount } = await import('../src/limits.ts');
  const own = L({ provider: 'anthropic', account: null, limitId: 'anthropic:week:all', usedPct: 97 });
  const second = L({ provider: 'anthropic', account: 'profile:second', limitId: 'anthropic:week:all', usedPct: 4 });
  const other = L({ provider: 'anthropic', account: 'profile:other', limitId: 'anthropic:week:all', usedPct: 50 });
  const g = L({ account: 'me@x' });
  assert.deepEqual(limitsOfSessionAccount([own, second, other], 'second'), [second]);
  assert.deepEqual(limitsOfSessionAccount([own, second, other, g], null), [own, g]);
  assert.deepEqual(limitsOfSessionAccount([own, second], 'default'), [own]);
  // no reading for the profile yet: nothing (the panel says "No reading yet"), never the owner's account
  assert.deepEqual(limitsOfSessionAccount([own], 'second'), []);
});
