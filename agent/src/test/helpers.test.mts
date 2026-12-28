import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectModeFromScreen, extractDraft, mapRegistryStatus, parseModelMenu, parseEffortSlider, screenSetModel, MODEL_SWITCH_ASK } from '../server.mjs';
import { parseClaudeArgs, isClaudeArgs } from '../proc.mjs';
import { hooksSettings } from '../hooksjson.mjs';

test('mode from the TUI screen', () => {
  assert.equal(detectModeFromScreen('...\n  ⏵⏵ accept edits on (shift+tab to cycle)'), 'acceptEdits');
  assert.equal(detectModeFromScreen('  ⏸ plan mode on (shift+tab to cycle)'), 'plan');
  assert.equal(detectModeFromScreen('  ? for shortcuts'), 'default');
  assert.equal(detectModeFromScreen('  Haiku 5.5 · low\n  ⏸ manual mode on'), 'default');
  assert.equal(detectModeFromScreen('  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents'), 'auto');
});

test('draft from the input box', () => {
  const screen = 'Claude: done\n╭──────────╮\n│ > write tests │\n╰──────────╯\n  ? for shortcuts';
  assert.equal(extractDraft(screen).text, 'write tests');
  assert.equal(extractDraft('╭─╮\n│ >  │\n╰─╯').text, null);
});

test('Claude Code registry -> state', () => {
  assert.equal(mapRegistryStatus('idle'), 'idle');
  assert.equal(mapRegistryStatus('busy'), 'working');
  assert.equal(mapRegistryStatus('shell'), 'idle');
  assert.equal(mapRegistryStatus('whatever'), 'unknown');
});

test('claude process and flag detection', () => {
  assert.ok(isClaudeArgs('claude --resume 0b98 -n Acme-Helpdesk --remote-control'));
  assert.ok(isClaudeArgs('/home/dev/.local/bin/claude --permission-mode auto --remote-control Regression-test'));
  assert.ok(!isClaudeArgs('claude mcp list'));
  assert.ok(!isClaudeArgs('claude -p hi'));
  assert.ok(!isClaudeArgs('node /x/claude-thing.js'));
  const a = parseClaudeArgs('claude --resume e17e -n Webshop - API --remote-control');
  assert.equal(a.resume, 'e17e'); assert.equal(a.name, 'Webshop - API'); assert.equal(a.remoteControl, true);
  const b = parseClaudeArgs('/x/claude --permission-mode auto --remote-control Regression-test');
  assert.equal(b.permissionMode, 'auto'); assert.equal(b.name, 'Regression-test');
});

test('hooks.json: all events, PermissionRequest without auto-allow, timeouts', () => {
  const h = hooksSettings('/h', { node: '/usr/bin/node' });
  assert.deepEqual(Object.keys(h.hooks).sort(), ['Elicitation', 'Notification', 'PermissionRequest', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit']);
  assert.equal(h.hooks.PermissionRequest[0].hooks[0].command, '/usr/bin/node /h/hook.mjs PermissionRequest');
  assert.equal(h.hooks.PermissionRequest[0].hooks[0].timeout, 86_520, '0.16.9: 24 h + 2 min');
  const t = hooksSettings('/h', { node: 'node', hookTimeoutSec: 20, waitSec: 10 });
  assert.equal(t.hooks.PermissionRequest[0].hooks[0].command, 'node /h/hook.mjs PermissionRequest --wait 10');
  assert.equal(t.hooks.PermissionRequest[0].hooks[0].timeout, 20);
});

test('/model menu', () => {
  const screen = `   Select model
     1. Default (recommended)  Sonnet 5.5 · Efficient for routine tasks
   ❯ 2. Sonnet ✔               Sonnet 5.5 · Efficient for routine tasks
     3. Fable                  Fable 5.1 · Most capable
     5. Haiku                  Haiku 5.5 · Fastest for quick answers
   Enter to set as default · s to use this session only · Esc to cancel`;
  const r = parseModelMenu(screen);
  assert.deepEqual(r.map(x => [x.n, x.label, x.selected]), [[1, 'Default', false], [2, 'Sonnet', true], [3, 'Fable', false], [5, 'Haiku', false]]);
  assert.equal(r[3].desc.startsWith('Haiku 5.5'), true);
});

test('/model menu in 2.1.310 (labels with versions, scroll arrow)', () => {
  const screen = `     1.  Default (recommended)  Opus 5.5 · Best for everyday, complex tasks
     4.  Sonnet 5.5             Most efficient for simpler tasks
   ❯ 5.  Haiku 5.5 ✔            Fastest for quick answers
   ↓ 10. Opus 4.8               Best for everyday, complex tasks`;
  assert.deepEqual(parseModelMenu(screen).map(x => [x.n, x.label, x.selected]), [[1, 'Default', false], [4, 'Sonnet 5.5', false], [5, 'Haiku 5.5', true], [10, 'Opus 4.8', false]]);
});

test('0.29.7: /model menu with Opus 5.6 and Sonnet 5.6 (Claude Code 2.1.355)', () => {
  const screen = `     1.  Default (recommended)  Opus 5.6 · Most capable for ambitious work
   ❯ 2.  Opus 5.6 ✔             Most capable for ambitious work
     3.  Sonnet 5.6             Most efficient for everyday tasks
     4.  Opus 5.5               For complex work and everyday tasks
   ↓ 5.  Sonnet 5.5             Most efficient for simpler tasks`;
  const rows = parseModelMenu(screen);
  assert.deepEqual(rows.map(x => [x.n, x.label, x.selected]), [[1, 'Default', false], [2, 'Opus 5.6', true], [3, 'Sonnet 5.6', false], [4, 'Opus 5.5', false], [5, 'Sonnet 5.5', false]]);
  // the full id the panel sends ("claude-sonnet-5-6") is compared as "sonnet 5.6": the 5.6 row, not 5.5
  assert.equal(rows.find(r => r.label.toLowerCase() === 'sonnet 5.6')?.n, 3);
});

test('parseEffortSlider: the ▲ marker above the level label (/effort slider, 2.1.316)', () => {
  const pad = ' '.repeat(69);
  const scr = (markerAt: number) => [
    '   Effort', '',
    `${pad}Faster                             Smarter`,
    `${pad}${'─'.repeat(markerAt)}▲${'─'.repeat(40 - markerAt)}      Ultracode  off`,
    `${pad}low     medium     high     xhigh      max      Tab to toggle`,
    '', '   ←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel',
  ].join('\n');
  assert.equal(parseEffortSlider(scr(1)), 'low');
  assert.equal(parseEffortSlider(scr(10)), 'medium');
  assert.equal(parseEffortSlider(scr(20)), 'high');
  assert.equal(parseEffortSlider(scr(29)), 'xhigh');
  assert.equal(parseEffortSlider(scr(39)), 'max');
  assert.equal(parseEffortSlider('no slider'), null);
});

test('0.16.11: /model - the question before switching a cached conversation; the screen confirms only the requested model', () => {
  const ask = ['   Switch model?', '   Your next response will be slower and use more tokens', '   This conversation is cached for the current model. Switching to Haiku 5.5 means the full history gets re-read.', '   ❯ 1. Yes, switch to Haiku 5.5', '     2. No, go back'].join('\n');
  assert.equal(MODEL_SWITCH_ASK.test(ask), true);
  assert.equal(MODEL_SWITCH_ASK.test('Select model\n ❯ 4. Sonnet 5.5 ✔   Most efficient'), false);
  // a line of an earlier switch on the screen does not confirm another model
  const old = '❯ /model\n  ⎿  Set model to Sonnet 5.5 for this session only\n❯ hello\n⏺ OK';
  assert.equal(screenSetModel(old), 'sonnet 5.5');
  assert.notEqual(screenSetModel(old), 'haiku 5.5');
  assert.equal(screenSetModel(old + '\n❯ /model\n  ⎿  Set model to `Haiku 5.5` for this session only'), 'haiku 5.5');
  assert.equal(screenSetModel('nothing here'), null);
});
