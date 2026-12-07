// Usage limit rules of a routine (0.22.0): legacy view -> rules, view -> form -> payload, validation, summaries,
// the pending retry line and the stopped_limit result. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LIMIT_ID, rulesOfView, limitsFormOf, limitsIssues, limitsPayload, nextRule, ruleLimitOptions, limitsSummary, viewLimitsSummary, retryPendingText, runLimitsText, type LimitsForm } from '../src/routineLimits.ts';
import { RUN_RESULT_LABEL, RUN_RESULT_CLS } from '../src/routines.ts';

const FABLE = 'anthropic:week:fable';
const FIVE = 'anthropic:5h:all';

test('legacy view: one rule from the threshold (null limit = the default), none without a threshold', () => {
  assert.deepEqual(rulesOfView({ limitThresholdPct: 80, limitId: null }), [{ limitId: DEFAULT_LIMIT_ID, skipAtPct: 80, stopAtPct: null }]);
  assert.deepEqual(rulesOfView({ limitThresholdPct: 70, limitId: FABLE }), [{ limitId: FABLE, skipAtPct: 70, stopAtPct: null }]);
  assert.deepEqual(rulesOfView({ limitThresholdPct: 80 }, 'x:default'), [{ limitId: 'x:default', skipAtPct: 80, stopAtPct: null }]);
  assert.deepEqual(rulesOfView({ limitThresholdPct: null, limitId: FABLE }), []);
  // a new hub's rules win over the mirrored legacy fields
  assert.deepEqual(rulesOfView({ limitThresholdPct: 85, limitId: null, limitRules: [] }), []);
  assert.deepEqual(rulesOfView({ limitThresholdPct: 85, limitRules: [{ limitId: FABLE, skipAtPct: null, stopAtPct: 95 }] }), [{ limitId: FABLE, skipAtPct: null, stopAtPct: 95 }]);
});

test('new routine: one rule on the default limit, skip at 85, no stop, retry off', () => {
  assert.deepEqual(limitsFormOf(null), { rules: [{ limitId: DEFAULT_LIMIT_ID, skip: '85', stop: '' }], retry: '' });
  assert.deepEqual(limitsPayload(limitsFormOf(null)), { limitRules: [{ limitId: DEFAULT_LIMIT_ID, skipAtPct: 85, stopAtPct: null }], limitRetryHours: null });
});

test('view -> form -> payload round trip; the payload never has the legacy fields', () => {
  const view = { limitThresholdPct: 85, limitId: null, limitRetryHours: 6,
    limitRules: [{ limitId: DEFAULT_LIMIT_ID, skipAtPct: 85, stopAtPct: null }, { limitId: FABLE, skipAtPct: 80, stopAtPct: 95 }, { limitId: FIVE, skipAtPct: null, stopAtPct: 99.5 }] };
  const f = limitsFormOf(view);
  assert.deepEqual(f, { rules: [{ limitId: DEFAULT_LIMIT_ID, skip: '85', stop: '' }, { limitId: FABLE, skip: '80', stop: '95' }, { limitId: FIVE, skip: '', stop: '99.5' }], retry: '6' });
  assert.deepEqual(limitsIssues(f), []);
  const p = limitsPayload(f);
  assert.deepEqual(p, { limitRules: view.limitRules, limitRetryHours: 6 });
  assert.deepEqual(Object.keys(p).sort(), ['limitRetryHours', 'limitRules']);
  for (const k of ['limitThresholdPct', 'limitId']) assert.ok(!(k in p), k);
  // legacy view round trip
  const legacy = limitsPayload(limitsFormOf({ limitThresholdPct: 70, limitId: FABLE }));
  assert.deepEqual(legacy, { limitRules: [{ limitId: FABLE, skipAtPct: 70, stopAtPct: null }], limitRetryHours: null });
  assert.deepEqual(limitsPayload(limitsFormOf({ limitThresholdPct: null })), { limitRules: [], limitRetryHours: null });
});

test('validation: duplicate limit, empty rule, stop not above skip, range, more than 6, retry hours', () => {
  const F = (rules: [string, string, string][], retry = ''): LimitsForm => ({ rules: rules.map(([limitId, skip, stop]) => ({ limitId, skip, stop })), retry });
  const texts = (f: LimitsForm) => limitsIssues(f, id => (id === FABLE ? 'Fable weekly' : id)).map(x => x.text);
  assert.deepEqual(texts(F([[DEFAULT_LIMIT_ID, '85', ''], [FABLE, '80', '95']], '168')), []);
  assert.deepEqual(texts(F([])), [], 'no rules = no limit conditions');
  assert.deepEqual(texts(F([[FABLE, '80', ''], [FABLE, '70', '']])), ['Limit 2: Fable weekly is already used above']);
  assert.deepEqual(limitsIssues(F([[FABLE, '80', ''], [FABLE, '70', '']]))[0].row, 1);
  assert.deepEqual(texts(F([[FABLE, '', '']])), ['Limit 1: set skip at, stop at or both']);
  assert.deepEqual(texts(F([[FABLE, '90', '90']])), ['Limit 1: stop at must be above skip at (90%)']);
  assert.deepEqual(texts(F([[FABLE, '90', '80']])), ['Limit 1: stop at must be above skip at (90%)']);
  assert.deepEqual(limitsIssues(F([[FABLE, '90', '80']])).map(x => [x.row, x.field]), [[0, 'stop']]);
  assert.deepEqual(texts(F([[FABLE, '0', ''], [FIVE, '', '101']])), ['Limit 1: skip at must be above 0 and at most 100', 'Limit 2: stop at must be above 0 and at most 100']);
  assert.deepEqual(texts(F([['', '85', '']])), ['Limit 1: choose a limit']);
  const seven = F(Array.from({ length: 7 }, (_, i) => [`l:${i}`, '85', ''] as [string, string, string]));
  assert.deepEqual(texts(seven), ['Up to 6 limits']);
  for (const bad of ['0', '169', '1.5', '-2', 'x']) assert.deepEqual(texts(F([[FABLE, '85', '']], bad)), ['Retry: whole hours from 1 to 168'], bad);
  for (const good of ['', '1', '168', ' 24 ']) assert.deepEqual(texts(F([[FABLE, '85', '']], good)), [], good);
});

test('Add limit: the first unused limit, none at 6 or when every limit is used; select options', () => {
  const opts = [{ id: DEFAULT_LIMIT_ID }, { id: FABLE }, { id: FIVE }];
  assert.deepEqual(nextRule(limitsFormOf(null), opts), { limitId: FABLE, skip: '', stop: '' });
  assert.equal(nextRule({ rules: opts.map(o => ({ limitId: o.id, skip: '85', stop: '' })), retry: '' }, opts), null);
  const six = { rules: Array.from({ length: 6 }, (_, i) => ({ limitId: `l:${i}`, skip: '85', stop: '' })), retry: '' };
  assert.equal(nextRule(six, [...opts, { id: 'l:9' }]), null);
  // the default limit without a reading and a rule's limit unknown now are still offered
  assert.deepEqual(ruleLimitOptions([{ id: FABLE, label: 'Anthropic: Fable' }], [{ limitId: 'gone:limit' }]).map(o => o.id), [DEFAULT_LIMIT_ID, FABLE, 'gone:limit']);
  assert.deepEqual(ruleLimitOptions([{ id: DEFAULT_LIMIT_ID, label: 'Anthropic: week' }], [{ limitId: DEFAULT_LIMIT_ID }]), [{ id: DEFAULT_LIMIT_ID, label: 'Anthropic: week' }]);
});

test('summaries: one rule, stop, other limit, several, retry', () => {
  assert.equal(limitsSummary([], ''), 'no limit threshold');
  assert.equal(limitsSummary([{ limitId: DEFAULT_LIMIT_ID, skip: '85', stop: '' }], ''), 'limit 85%');
  assert.equal(limitsSummary([{ limitId: DEFAULT_LIMIT_ID, skip: '85', stop: '95' }], '6'), 'limit 85%, stop 95% · retry within 6 h');
  assert.equal(limitsSummary([{ limitId: FABLE, skip: '', stop: '95' }], ''), `stop 95% (${FABLE})`);
  assert.equal(limitsSummary([{ limitId: DEFAULT_LIMIT_ID, skip: '85', stop: '' }, { limitId: FABLE, skip: '80', stop: '95' }], ''), '2 limits');
  assert.equal(viewLimitsSummary({ limitThresholdPct: 70, limitId: null }), 'limit 70%');
  assert.equal(viewLimitsSummary({ limitThresholdPct: 85, limitRules: [{ limitId: DEFAULT_LIMIT_ID, skipAtPct: 85, stopAtPct: null }, { limitId: FABLE, skipAtPct: null, stopAtPct: 95 }], limitRetryHours: 4 }), '2 limits · retry within 4 h');
});

test('pending retry line, run limit readings, the stopped_limit result', () => {
  const fmt = (iso: string) => iso.slice(11, 16);
  assert.equal(retryPendingText({ tickAt: '2026-11-23T07:30:00Z', nextTryAt: '2026-11-23T09:30:00Z', until: '2026-11-23T13:30:00Z' }, fmt),
    'Retry pending: the 07:30 run was skipped at the limit; next check 09:30, until 13:30');
  assert.equal(retryPendingText(null, fmt), null);
  assert.equal(runLimitsText([{ limitId: FABLE, label: 'weekly limit (Fable)', pct: 96, skipAtPct: 85, stopAtPct: 95, source: 'probe', at: '' }, { limitId: FIVE, label: null, pct: null, skipAtPct: 90, stopAtPct: null }]),
    `weekly limit (Fable) 96% (skip 85%, stop 95%); ${FIVE} no reading (skip 90%)`);
  assert.equal(runLimitsText(undefined), '');
  assert.equal(RUN_RESULT_LABEL.stopped_limit, 'stopped (limit)');
  assert.equal(RUN_RESULT_CLS.stopped_limit, RUN_RESULT_CLS.timeout, 'shown like a timed out run');
});

// 0.26.15: use what is left before the reset
import { resetUseFormOf, resetUseIssues, resetUsePayload, resetUseSummary, scheduleOk } from '../src/routineLimits.ts';

test('before the reset: form of a view, payload, validation, summary, empty schedule only when on', () => {
  const off = resetUseFormOf(null);
  assert.deepEqual(off, { on: false, limitId: DEFAULT_LIMIT_ID, hours: '12', below: '60' });
  assert.deepEqual(resetUsePayload(off), { resetUse: null });
  assert.deepEqual(resetUseIssues(off), []);
  const f = resetUseFormOf({ resetUse: { limitId: 'anthropic:session', hours: 3, belowPct: 40 } });
  assert.deepEqual(f, { on: true, limitId: 'anthropic:session', hours: '3', below: '40' });
  assert.deepEqual(resetUsePayload(f), { resetUse: { limitId: 'anthropic:session', hours: 3, belowPct: 40 } });
  assert.deepEqual(resetUseIssues({ ...f, hours: '73', below: '100' }), ['Before the reset: whole hours from 1 to 72', 'Before the reset: a whole % from 1 to 99']);
  assert.deepEqual(resetUseIssues({ ...f, limitId: '', hours: '', below: '1.5' }).length, 3);
  assert.equal(resetUseSummary({ limitId: DEFAULT_LIMIT_ID, hours: 12, below: 60 }), 'before the reset: 12 h, below 60%');
  assert.equal(resetUseSummary({ limitId: 'anthropic:session', hours: '3', below: '40' }), 'before the reset: 3 h, below 40% (anthropic:session)');
  assert.equal(resetUseSummary(null), '');
  assert.equal(scheduleOk('', off), false);
  assert.equal(scheduleOk('  ', f), true);
  assert.equal(scheduleOk('0 7 * * 1-5', off), true);
  assert.equal(scheduleOk('0 7 * *', f), false);
});
