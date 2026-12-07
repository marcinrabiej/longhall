import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPermissionRequestOutput, buildPreToolUseOutput, buildElicitationOutput, askUserQuestionInput } from '../hookout.mjs';

const sugg = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'date' }], behavior: 'allow', destination: 'localSettings' }];

test('PermissionRequest: allow, deny, allow_always', () => {
  assert.deepEqual(buildPermissionRequestOutput('allow'), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } });
  assert.deepEqual(buildPermissionRequestOutput('deny', { message: 'not now' }), { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'not now' } } });
  assert.deepEqual(buildPermissionRequestOutput('allow_always', { suggestions: sugg }).hookSpecificOutput.decision, { behavior: 'allow', updatedPermissions: sugg });
  assert.equal(buildPermissionRequestOutput('allow_always', { suggestions: sugg, destination: 'session' }).hookSpecificOutput.decision.updatedPermissions[0].destination, 'session');
  assert.throws(() => buildPermissionRequestOutput('allow_always', { suggestions: [] }), /permission_suggestions/);
  // suggestions without addRules (a real payload for `date >> dates.log`) -> a rule for exactly this command is added
  const dirs = [{ type: 'addDirectories', directories: ['/home/dev/longhall-test'], destination: 'session' }];
  assert.deepEqual(buildPermissionRequestOutput('allow_always', { suggestions: dirs, toolName: 'Bash', toolInput: { command: 'date >> dates.log' } }).hookSpecificOutput.decision.updatedPermissions,
    [dirs[0], { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'date >> dates.log' }], behavior: 'allow', destination: 'session' }]);
  assert.deepEqual(buildPermissionRequestOutput('allow_always', { suggestions: null, rules: ['Bash(npm test:*)'] }).hookSpecificOutput.decision.updatedPermissions,
    [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }], behavior: 'allow', destination: 'session' }]);
  assert.deepEqual(buildPermissionRequestOutput('allow', { updatedInput: { command: 'date -u' } }).hookSpecificOutput.decision, { behavior: 'allow', updatedInput: { command: 'date -u' } });
});

test('PreToolUse and Elicitation', () => {
  assert.deepEqual(buildPreToolUseOutput('allow', { updatedInput: { a: 1 } }), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { a: 1 } } });
  assert.deepEqual(buildPreToolUseOutput('deny', { message: 'x' }), { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'x' } });
  assert.deepEqual(buildElicitationOutput('allow', { updatedInput: { name: 'A' } }), { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'accept', content: { name: 'A' } } });
  assert.deepEqual(buildElicitationOutput('deny'), { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'decline' } });
});

test('AskUserQuestion: answers by number and label, multiSelect comma-separated', () => {
  const input = { questions: [
    { question: 'Color?', header: 'Color', options: [{ label: 'Red' }, { label: 'Green' }], multiSelect: false },
    { question: 'Extras?', header: 'Extras', options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }], multiSelect: true },
  ] };
  const out = askUserQuestionInput(input, ['2', '1,3']);
  assert.deepEqual(out.answers, { 'Color?': 'Green', 'Extras?': 'A, C' });
  assert.equal(out.questions, input.questions);
  assert.deepEqual(askUserQuestionInput(input, ['Blue']).answers, { 'Color?': 'Blue' });
  assert.throws(() => askUserQuestionInput({}, ['1']), /no questions/);
});

test('ExitPlanMode: approval = allow + updatedInput (plan echo) + setMode to the chosen mode', () => {
  const plan = { plan: '## Plan\n1. hello.txt', planFilePath: '/h/.claude/plans/p.md' };
  const d = buildPermissionRequestOutput('allow', { toolName: 'ExitPlanMode', toolInput: plan }).hookSpecificOutput.decision;
  assert.equal(d.behavior, 'allow');
  assert.deepEqual(d.updatedInput, plan);
  assert.deepEqual(d.updatedPermissions, [{ type: 'setMode', mode: 'default', destination: 'session' }]);
  const d2 = buildPermissionRequestOutput('allow', { toolName: 'ExitPlanMode', toolInput: plan, mode: 'acceptEdits' }).hookSpecificOutput.decision;
  assert.deepEqual(d2.updatedPermissions, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
  assert.throws(() => buildPermissionRequestOutput('allow', { toolName: 'ExitPlanMode', toolInput: plan, mode: 'bypassPermissions' }), /mode/);
  // rejecting the plan unchanged (deny with a reason)
  assert.equal(buildPermissionRequestOutput('deny', { toolName: 'ExitPlanMode', toolInput: plan, message: 'change it' }).hookSpecificOutput.decision.behavior, 'deny');
});
