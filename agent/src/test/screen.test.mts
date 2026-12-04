// TUI screen parser on sanitized Claude Code 2.1.316 (and 2.1.322: /permissions) screen layouts with synthetic metadata (agent/test-fixtures/screens, capture-pane -e).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseInput, parseDialog, parseScreen, pasteComplete } from '../screen.mjs';

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test-fixtures', 'screens');
const fx = (n: string) => readFileSync(join(FIX, n), 'utf8');

test('screen: Bash permission dialog - options, question, no input box', () => {
  const s = parseScreen(fx('permission-dialog.ansi'));
  assert.equal(s.input.present, false);
  assert.ok(s.dialog);
  assert.equal(s.dialog!.kind, 'permission');
  assert.equal(s.dialog!.question, 'Do you want to proceed?');
  assert.deepEqual(s.dialog!.options.map(o => o.key), ['1', '2', '3', '4']);
  assert.equal(s.dialog!.options[0].label, 'Yes');
  assert.equal(s.dialog!.options[0].selected, true);
  assert.equal(s.dialog!.options[3].label, 'No');
  assert.match(s.dialog!.text, /date >> x\.log/);
  assert.match(s.dialog!.footer || '', /Esc to cancel/);
});

test('screen: permission dialog with the right edge of the side panel (│) - labels without the frame', () => {
  const d = parseDialog(fx('permission-dialog-sidebar.ansi'))!;
  assert.equal(d.kind, 'permission');
  assert.equal(d.question, 'Do you want to proceed?');
  assert.deepEqual(d.options.map(o => o.label), ['Yes', 'Yes, and always allow access to /home/tester/longhall-test/fix-dialog from this project', 'Yes, and switch to auto mode · auto mode handles these prompts for you', 'No']);
  assert.equal(d.options[3].description, undefined);
});

test('screen: plan approval (ExitPlanMode) with the plan text', () => {
  const d = parseDialog(fx('plan-dialog.ansi'))!;
  assert.equal(d.kind, 'plan');
  assert.match(d.question || '', /Would you like to proceed/);
  assert.deepEqual(d.options.map(o => o.label.slice(0, 22)), ['Yes, and use auto mode', 'Yes, manually approve ', 'Tell Claude what to ch']);
  assert.equal(d.options[2].needsText, true);
  assert.match(d.text, /hello\.txt/);
});

test('screen: AskUserQuestion - options with descriptions, text options flagged', () => {
  const d = parseDialog(fx('ask-dialog.ansi'))!;
  assert.equal(d.kind, 'question');
  assert.equal(d.question, 'Which color do you prefer?');
  assert.deepEqual(d.options.map(o => o.label), ['Red', 'Green', 'Blue', 'Type something.', 'Chat about this']);
  assert.equal(d.options[3].needsText, true);
  assert.equal(d.options[0].description, 'Red');
});

test('screen: input box - a dim placeholder is an empty draft, typed text is a draft', () => {
  assert.deepEqual(parseInput(fx('idle-placeholder.ansi')), { present: true, draft: null, lines: 1 });
  assert.equal(parseInput(fx('idle-draft.ansi')).draft, 'hello draft');
  // 0.24.3: 2.1.334 draws the cursor as an inverse cell on the placeholder's first letter - still an empty draft;
  // typed text with the cursor on its first letter stays a draft
  assert.deepEqual(parseInput(fx('idle-placeholder-cursor.ansi')), { present: true, draft: null, lines: 1 });
  assert.equal(parseInput(fx('idle-draft-cursor.ansi')).draft, 'fix the login bug');
  // the next-prompt suggestion after a turn ("❯ commit this", dim) is not a draft either
  assert.equal(parseInput(fx('idle-suggestion.ansi')).draft, null);
  assert.equal(parseDialog(fx('idle-draft.ansi')), null);
  // while working the input box is on screen; the message echo "❯ " in the history is neither the box nor an option
  const w = parseScreen(fx('working.ansi'));
  assert.equal(w.input.present, true);
  assert.equal(w.input.draft, null);
  assert.equal(w.dialog, null);
});

test('screen: multi-line draft and a screen without box and dialog', () => {
  const rule = '─'.repeat(60);
  const scr = `● answer\n${rule} session ─\n❯ line one\n  line two\n  line three\n${rule}\n  Haiku 5.5 · low\n  ⏸ manual mode on`;
  assert.equal(parseInput(scr).draft, 'line one\nline two\nline three');
  assert.equal(parseInput(scr).lines, 3);
  const none = parseScreen('$ ls\nfoo bar\n$ ');
  assert.equal(none.input.present, false);
  assert.equal(none.dialog, null);
  // a numbered list in the history above the input box is not a dialog
  const list = `  1. Create file\n  2. Verify\n${rule}\n❯ \n${rule}\n  ⏸ manual mode on`;
  assert.equal(parseScreen(list).dialog, null);
});

test('screen: dialog without options but with a footer (e.g. a slider), stable fingerprint', () => {
  const d = parseDialog('Effort\n  low   medium   high\n  ▲\nEnter to confirm · Esc to cancel')!;
  assert.ok(d);
  assert.equal(d.options.length, 0);
  const a = parseDialog(fx('permission-dialog.ansi'))!, b = parseDialog(fx('permission-dialog.ansi'))!;
  assert.equal(a.id, b.id);
  assert.notEqual(a.id, parseDialog(fx('ask-dialog.ansi'))!.id);
});

test('screen: settings dialog without numbered options - title, rows with values, cursor, footer keys', async () => {
  const { footerKeys } = await import('../screen.mjs');
  const d = parseDialog(fx('form-dialog.ansi'))!;
  assert.ok(d);
  assert.equal(d.question, 'Teach auto mode about your environment?');
  assert.match(d.text, /^Claude Code reads this project/);
  assert.equal(d.options.length, 0);
  assert.deepEqual(d.rows, [
    { label: 'How you use Claude here', value: 'Mixed', selected: false },
    { label: 'Also scan shell history', value: 'true', selected: true },
    { label: 'Also scan your other repos', value: 'false', selected: false },
    { label: 'Continue', selected: false },
  ]);
  assert.deepEqual(d.keys.map(k => k.key), ['Left', 'Right', 'Enter', 'Escape']);
  assert.equal(d.keys.find(k => k.key === 'Enter')!.label, 'continue');
  // moving the cursor or changing a value changes id, not baseId
  const moved = parseDialog(fx('form-dialog.ansi').replace('❯ Also scan shell history', '  Also scan shell history').replace('  Also scan your other repos', '❯ Also scan your other repos'))!;
  assert.notEqual(moved.id, d.id);
  assert.equal(moved.baseId, d.baseId);
  assert.deepEqual(footerKeys('Enter to select · ↑/↓ to navigate · Esc to cancel').map(k => k.key), ['Enter', 'Up', 'Down', 'Escape']);
  // numbered dialogs keep rows empty and baseId = id
  const p = parseDialog(fx('permission-dialog.ansi'))!;
  assert.deepEqual(p.rows, []);
  assert.equal(p.baseId, p.id);
});

test('screen: a side panel on the right (│ at a fixed column) is cut off - the dialog has no text from it', async () => {
  const { sidePanelColumn } = await import('../screen.mjs');
  // Synthetic rule diff in the sidebar; none of its text belongs to the dialog.
  const W = 70;
  const L = (left: string, right: string) => left.padEnd(W) + '│' + right;
  const rows = [
    ...Array.from({ length: 6 }, (_, i) => L(`  history line ${i}`, ` panel ${i} - noise text`)),
    L('─'.repeat(W), '──────'),
    L(' Bash command', ' 63 -- **Rule** something'),
    L(' Raise limits and re-export', ' 64 more panel'),
    L(' │ python3 - <<EOF', ' 65 +- added line'),
    L(' │ EOF', ' 66 panel'),
    L(' Hook PreToolUse:Bash requires confirmation for this command:', '    -fixture missing'),
    L(' Please confirm the sample command.', ' x'),
    L('', ''),
    L(' Do you want to proceed?', '    -fixture split into steps'),
    L(' ❯ 1. Yes', '    -fixture action removed.'),
    L('   2. No', ' 65 +- **fixture output rule**'),
    L('', ''),
    L(' Esc to cancel · Tab to amend', ' panel end'),
  ];
  assert.equal(sidePanelColumn(rows), W);
  const d = parseDialog(rows.join('\n'))!;
  assert.equal(d.kind, 'permission');
  assert.equal(d.question, 'Do you want to proceed?');
  assert.deepEqual(d.options.map(o => o.label), ['Yes', 'No']);
  assert.ok(!/panel|fixture/.test(d.text), d.text);
  assert.match(d.text, /Raise limits and re-export/);
});

test('screen: shell mode ("!" prompt) is an input box flagged shell, the draft keeps its "!" (0.15.2)', () => {
  assert.deepEqual(parseInput(fx('shell-mode-draft.ansi')), { present: true, draft: '! curl -fsSL https://antigravity.google/cli/install.sh | bash', lines: 1, shell: true });
  assert.deepEqual(parseInput(fx('shell-mode-empty.ansi')), { present: true, draft: null, lines: 1, shell: true });
  // the "! for shell mode" hint below the box is not a prompt
  assert.equal(parseInput(fx('idle-placeholder.ansi')).shell, undefined);
});

test('pasteComplete: whitespace and wrapping ignored, image path may be [Image #N], a missing piece is caught (0.15.8)', () => {
  const msg = 'the sample panel shows a label for paused test sessions.\n\n/Users/tester/.local/state/longhall/uploads/2025-01-02T03-04-05-000Z-aaaaaaaa-bbbbbb.png';
  assert.equal(pasteComplete(msg, 'the sample panel shows a label for\npaused test sessions.\n\n/Users/tester/.local/state/longhall/uploads/2025-01-02T03-04-05-0\n00Z-aaaaaaaa-bbbbbb.png'), true);
  assert.equal(pasteComplete(msg, 'the sample panel shows a label for paused test sessions. [Image #1]'), true);
  assert.equal(pasteComplete(msg, 'the sample panel\n\n/Users/tester/.local/state/longhall/uploads/2025-01-02T03-04-05-000Z-aaaaaaaa-bbbbbb.png'), false);
  assert.equal(pasteComplete('plain', null), false);
  assert.equal(pasteComplete('! bash tools/x.sh', '! bash tools/x.sh'), true);
  assert.equal(pasteComplete('a long one', '[Pasted text #1 +42 lines]'), true);
  // decomposed Polish text from the panel vs the composed one on the screen
  assert.equal(pasteComplete('Zażółć gęślą jaźń test'.normalize('NFD'), 'Zażółć gęślą jaźń test'), true);
  assert.equal(pasteComplete('Zażółć gęślą jaźń test', 'Zażółć gęślą jaźń test'.normalize('NFD')), true);
  assert.equal(pasteComplete('Zażółć gęślą jaźń test'.normalize('NFD'), 'Zażółć gęślą'), false);
});

test('turnLeadInfo: collapsed tool groups of the fullscreen TUI (2.1.318) end the previous text (0.16.3)', async () => {
  const { turnLeadInfo, isToolSummary } = await import('../screen.mjs');
  const rule = '─'.repeat(80);
  const screen = ['❯ check the mail', '', '  Read 1 file, called notes-mcp, gmail-work, whatsapp 7 times, ran 3 shell commands', '', '⏺ Reading the new mail first.', '',
    '  Read 3 files, called gmail-work, ran 5 shell commands', '', '⏺ Checking the bill.', '', '  Called gmail-drafts', '', '⏺ Two new things:', '', '  - a mail', '', '  Draft r-1:', '', '  Hi,', '  Read the attached file, then call me.', '', rule, ' ☐ Mail', 'Send it?', '❯ 1. Send', rule, 'Enter to select · ↑/↓ to navigate · Esc to cancel'].join('\n');
  assert.deepEqual(turnLeadInfo(screen), { text: 'Two new things:\n\n- a mail\n\nDraft r-1:\n\nHi,\nRead the attached file, then call me.', complete: true });
  const L = ['', '  Called gmail-drafts', '', '  Read the attached file, then call me.', '', '  read 2 files', '', '  Ran 2 shell commands', 'x'];
  assert.deepEqual([1, 3, 5, 7].map(i => isToolSummary(L, i)), [true, false, false, false]);
});

test('turnLeadInfo: a text cut at the top of a fullscreen TUI screen is incomplete; the enlarged screen is complete (0.16.3)', async () => {
  const { turnLeadInfo, DIALOG_FOOTER } = await import('../screen.mjs');
  const rule = '─'.repeat(80);
  const dialog = [rule, ' ☐ Mail', 'Send it?', '❯ 1. Send', '  2. Not yet', rule, 'Enter to select · ↑/↓ to navigate · Esc to cancel'];
  // the visible 50 rows start in the middle of the draft: no "⏺" at all
  const cut = ['  - na dole zostały szare linie;', '', '  Draft r-1:', '', '  Od: sender@example.com', '  Do: recipient@example.com', '', '  Hi,', '  text.', ...dialog].join('\n');
  assert.deepEqual(turnLeadInfo(cut), { text: null, complete: false });
  assert.ok(DIALOG_FOOTER.test(cut));
  // the tail of an earlier text above a later text block: still cut
  const tail = ['  end of the first text.', '', '⏺ Second text.', ...dialog].join('\n');
  assert.deepEqual(turnLeadInfo(tail), { text: 'Second text.', complete: false });
  // the same turn on an enlarged screen: prompt, tool, the whole text
  const full = ['❯ check Anahit', '', '⏺ gmail-drafts - create_draft (MCP)(to: "a@b.c")', '  ⎿  Draft created', '', '⏺ Summary:', '', '  - item', '', '  Draft r-1:', '', '  Od: sender@example.com', '  Do: recipient@example.com', '', '  Hi,', '  text.', ...dialog].join('\n');
  assert.deepEqual(turnLeadInfo(full), { text: 'Summary:\n\n- item\n\nDraft r-1:\n\nOd: sender@example.com\nDo: recipient@example.com\n\nHi,\ntext.', complete: true });
  // a text block at the very top edge of the capture (nothing above it) may have been cut: incomplete
  assert.equal(turnLeadInfo(['⏺ Only text.', ...dialog].join('\n')).complete, false);
  assert.equal(turnLeadInfo(['', '❯ q', '', '⏺ Only text.', ...dialog].join('\n')).complete, true);
  // 0.16.5: a question asked right away (no text in this turn): the previous turn's answer is not its lead
  assert.deepEqual(turnLeadInfo(['❯ list fruits', '', '⏺ 1. Apple', '  2. Pear', '', '❯ ask me which drafts to send', '', ...dialog].join('\n')), { text: null, complete: true });
});

test('turnLead: the text Claude wrote after the last tool call, up to the dialog; sidebar cut; none after a tool (0.16.1)', async () => {
  const { turnLead } = await import('../screen.mjs');
  const rule = '─'.repeat(80);
  const probe = ['❯ Test: napisz tekst, potem zapytaj', '  i nic więcej.', '', '⏺ TEKST-PRZED-PYTANIEM', '', rule, ' ☐ Test', 'Czy działa?', '❯ 1. Tak', '  2. Nie', rule, 'Enter to select'].join('\n');
  assert.equal(turnLead(probe), 'TEKST-PRZED-PYTANIEM');
  const mail = ['❯ wyślij maila', '', '⏺ Bash(ls -la)', '  ⎿  ok', '', '⏺ gmail-drafts - create_draft (MCP)(to: "a@b.c")', '  ⎿  Draft created', '', '⏺ Wysyłam ten mail:', '', '  Od: sender@example.com', '  Do: recipient@example.com', '', '  Hi Recipient,', '  long line that the terminal', '  wrapped here.', '', rule, 'Question'].join('\n');
  assert.equal(turnLead(mail), 'Wysyłam ten mail:\n\nOd: sender@example.com\nDo: recipient@example.com\n\nHi Recipient,\nlong line that the terminal\nwrapped here.');
  // text before tools only = already in the transcript: nothing
  const before = ['❯ x', '', '⏺ Najpierw sprawdzę.', '', '  Running 2 shell commands…', '  ⎿  $ ls', '', '✻ Whisking… (3s)', rule, '❯ ', rule].join('\n');
  assert.equal(turnLead(before), null);
  // a right sidebar in one column
  const side = probe.split('\n').map((l, i) => (i < 6 ? `${l.padEnd(60)}│ sidebar ${i}` : l)).join('\n');
  assert.equal(turnLead(side), 'TEKST-PRZED-PYTANIEM');
  assert.equal(turnLead('no claude here'), null);
});

test('0.16.9: a dialog in a window left enlarged (hundreds of blank rows under it) is still found', () => {
  const base = fx('ask-dialog.ansi').replace(/\s+$/, '');
  const tall = base + '\n' + Array(420).fill(' '.repeat(40)).join('\n') + '\n';
  const d = parseDialog(tall)!;
  assert.ok(d, 'dialog found');
  assert.equal(d.kind, 'question');
  assert.deepEqual(d.options.map(o => o.label), ['Red', 'Green', 'Blue', 'Type something.', 'Chat about this']);
  assert.equal(parseScreen(tall).dialog?.question, 'Which color do you prefer?');
});

test('0.16.10: an option preview drawn in a frame next to the options - labels clean, the preview apart, for the highlighted option', () => {
  const pad = (left: string, right: string) => left.padEnd(34) + right;
  const rule = '─'.repeat(160);
  const screen = [
    '⏺ I rewrote the draft; the full text is in the preview of "Send".',
    '',
    rule,
    ' ☐ Drafts',
    '│ Draft to Ms. Example, subject "Shop assistant". Full text in the preview. What should I do?',
    pad('❯ 1. Send', '┌' + '─'.repeat(130)),
    pad('  2. Not yet', '│ From: Sender Example <sender@example.com>'.padEnd(131) + '│'),
    pad('  3. Delete draft', '│ To: someone@example.com'),
    pad('', '│ Subject: Shop assistant'),
    pad('', '│'),
    pad('', '│ Good morning,'),
    pad('', '│'),
    pad('', '│ the assistant has been running for a month - how do you like it?'),
    pad('', '│'),
    pad('', '│ Best regards,'),
    pad('', '│ Sender'),
    pad('', '└' + '─'.repeat(130)),
    pad('', 'Notes: press n to add notes'),
    rule,
    '  Chat about this',
    'Enter to select · ↑/↓ to navigate · n to add notes · Esc to cancel',
  ].join('\n');
  const d = parseDialog(screen)!;
  assert.equal(d.kind, 'question');
  assert.equal(d.question, 'Draft to Ms. Example, subject "Shop assistant". Full text in the preview. What should I do?');
  assert.deepEqual(d.options.map(o => o.label), ['Send', 'Not yet', 'Delete draft']); // "Chat about this" has no number on this screen
  assert.equal(d.options[0].selected, true);
  assert.equal(d.options.some(o => o.description), false, 'no frame text in the descriptions');
  assert.equal(d.options[0].preview, ['From: Sender Example <sender@example.com>', 'To: someone@example.com', 'Subject: Shop assistant', '', 'Good morning,', '', 'the assistant has been running for a month - how do you like it?', '', 'Best regards,', 'Sender'].join('\n'));
  assert.equal(d.options[1].preview, undefined);
  // the highlighted option moved: the same dialog (fingerprint without the preview), the preview with option 2
  const d2 = parseDialog(screen.replace('❯ 1. Send', '  1. Send').replace('  2. Not yet', '❯ 2. Not yet'))!;
  assert.equal(d2.options[1].preview?.startsWith('From:'), true);
  assert.equal(d2.options[0].preview, undefined);
  assert.equal(d2.baseId, d.baseId);
});

test('0.16.10: a frame not next to the options (a plan, a command) is not taken for a preview', () => {
  const d = parseDialog(fx('plan-dialog.ansi'))!;
  assert.equal(d.options.some(o => o.preview), false);
  const p = parseDialog(fx('permission-dialog-sidebar.ansi'))!;
  assert.equal(p.options.some(o => o.preview), false);
});

// 0.16.23: /permissions (Claude Code 2.1.322). The word "Permissions" in the header made every screen of it a tool
// "permission" dialog: the list rows became one-key answers (a digit; on "Recently blocked" a row's approval), the
// panel showed neither the key bar nor the tabs nor a text field, and a phone could press the digit.
test('0.16.23: /permissions is a settings screen, never a permission request - tabs, rows, search box, no options', () => {
  const d = parseDialog(fx('permissions-allow-list.ansi'))!;
  assert.equal(d.kind, 'settings');
  assert.deepEqual(d.options, [], 'no one-key options');
  assert.deepEqual(d.tabs, [
    { label: 'Recently blocked', selected: false }, { label: 'Allow', selected: true }, { label: 'Ask', selected: false },
    { label: 'Deny', selected: false }, { label: 'Auto mode', selected: false }, { label: 'Workspace', selected: false },
  ]);
  assert.equal(d.question, 'Permissions: Allow');
  assert.equal(d.text, "Claude Code won't ask before using allowed tools.");
  assert.deepEqual(d.rows.map(r => [r.num, r.label, r.selected]), [
    [1, 'Add a new rule…', false], [2, 'Bash(npm run build:*)', true], [3, 'Bash(npm test:*)', false], [4, 'Bash(git status)', false],
    [5, 'Bash(git diff:*)', false], [6, 'Bash(git log:*)', false], [7, 'Bash(curl:*)', false], [8, 'Bash(make lint)', false],
    [9, 'Bash(./scripts/check.sh:*)', false], [10, 'Edit', false], // "↓ 10. Edit": more rows below
  ]);
  assert.deepEqual(d.input, { kind: 'search', value: null, placeholder: 'Search…', focused: false });
  assert.deepEqual(d.keys.map(k => k.key), ['Up', 'Down', 'Enter', 'Left', 'Right', 'Escape']);
  // the search box has the focus: no cursor in the list, the footer names no Enter
  const s = parseDialog(fx('permissions-allow-search.ansi'))!;
  assert.equal(s.kind, 'settings');
  assert.equal(s.rows.some(r => r.selected), false);
  assert.deepEqual(s.keys.map(k => k.key), ['Left', 'Right', 'Down', 'Escape']);
  // "/" gave the search box the focus and "curl" was typed: the footer of that state is a dialog footer too
  const f = parseDialog(fx('permissions-search-typed.ansi'))!;
  assert.equal(f.kind, 'settings');
  assert.deepEqual(f.input, { kind: 'search', value: 'curl', placeholder: null, focused: true });
  assert.deepEqual(f.rows.map(r => r.label), ['Bash(curl:*)']);
  assert.deepEqual(f.keys.map(k => [k.key, k.label]), [['Enter', 'select'], ['Down', 'select'], ['Up', 'tabs'], ['Escape', 'clear']]);
});

test('0.16.23: Recently blocked rows are rows, not options to approve with a digit', () => {
  // the layout of a real 2.1.322 screen (11.11): rows without numbers, the highlighted row's details in a ╌ frame
  const d = parseDialog(fx('permissions-recent-blocked.ansi'))!;
  assert.equal(d.kind, 'settings');
  assert.deepEqual(d.options, []);
  assert.equal(d.tabs!.find(t => t.selected)!.label, 'Recently blocked');
  assert.equal(d.question, 'Permissions: Recently blocked');
  assert.equal(d.rows.length, 5);
  assert.deepEqual(d.rows[1], { label: '✘ Write the deploy token to the shared secret store', value: 'Auto mode: [Secret-Store Writes]', selected: true });
  assert.equal(d.text, 'Commands auto mode recently blocked. Approving adds no rule.\nBash: sample-secrets put deploy/token --from-env', 'no ╌ frame lines');
  assert.equal(d.keys.find(k => k.key === 'Enter')!.label, 'approve');
  assert.equal(d.keys.find(k => k.key === 'Escape')!.label, 'close');
  assert.equal(d.input, null);
  // 0.16.24: a row that cannot be approved - no Enter, and no ←/→ in the footer (the tabs are still there)
  const u = parseDialog(fx('permissions-recent-blocked-unapprovable.ansi'))!;
  assert.equal(u.rows.findIndex(r => r.selected), 2);
  assert.match(u.text, /This row can't be approved here/);
  assert.deepEqual(u.keys.map(k => k.key), ['Up', 'Down', 'Escape']);
  assert.equal(u.tabs!.length, 6);
});

test('0.16.23: tabs and sub-screens of /permissions keep one baseId; the screen id follows the cursor and the tab', () => {
  const names = ['allow-list', 'allow-search', 'search-typed', 'recent-blocked', 'recent-blocked-unapprovable', 'workspace', 'auto-mode', 'add-rule', 'rule-where', 'delete-rule', 'auto-add-rule'];
  const ds = names.map(n => parseDialog(fx(`permissions-${n}.ansi`))!);
  for (const [i, d] of ds.entries()) assert.equal(d.kind, 'settings', names[i]);
  assert.equal(new Set(ds.map(d => d.baseId)).size, 1);
  assert.equal(new Set(ds.map(d => d.id)).size, ds.length);
  // a real permission dialog is untouched
  const p = parseDialog(fx('permission-dialog.ansi'))!;
  assert.equal(p.kind, 'permission');
  assert.notEqual(p.baseId, ds[0].baseId);
});

test('0.16.23: /permissions sub-screens - text fields, the place to save a rule, Yes / No', () => {
  const add = parseDialog(fx('permissions-add-rule.ansi'))!;
  assert.equal(add.question, 'Add ask permission rule');
  assert.deepEqual(add.tabs, []);
  assert.deepEqual(add.input, { kind: 'text', value: 'Bash(sample-tool:*)', placeholder: null, focused: true });
  assert.deepEqual(add.keys.map(k => [k.key, k.label]), [['Enter', 'submit'], ['Escape', 'cancel']]);
  const auto = parseDialog(fx('permissions-auto-add-rule.ansi'))!;
  assert.equal(auto.question, 'Add soft allow rule');
  assert.deepEqual(auto.input, { kind: 'text', value: null, placeholder: 'Enter rule…', focused: true });
  const where = parseDialog(fx('permissions-rule-where.ansi'))!;
  assert.equal(where.kind, 'settings');
  assert.match(where.text, /Where should this rule be saved\?/);
  assert.deepEqual(where.options, []);
  assert.deepEqual(where.rows.map(r => [r.num, r.label, r.value, r.selected]), [
    [1, 'Project settings (local)', 'Saved in .claude/settings.local.json', true],
    [2, 'Project settings', 'Checked in at .claude/settings.json', false],
    [3, 'User settings', 'Saved in at ~/.claude/settings.json', false],
  ]);
  const del = parseDialog(fx('permissions-delete-rule.ansi'))!;
  assert.equal(del.question, 'Delete denied tool?');
  assert.deepEqual(del.rows, [{ label: 'Yes', selected: false }, { label: 'No', selected: true }]);
  assert.match(del.text, /mcp__example_mail/);
  const ws = parseDialog(fx('permissions-workspace.ansi'))!;
  assert.equal(ws.question, 'Permissions: Workspace');
  assert.match(ws.text, /Original working directory/);
  assert.deepEqual(ws.rows.map(r => r.label), ['/home/tester/shared', '/home/tester/projects', 'Add directory…']);
  assert.equal(ws.input, null);
  // auto mode rules wrap under their text: the further lines belong to the row
  const am = parseDialog(fx('permissions-auto-mode.ansi'))!;
  assert.equal(am.rows.length, 6);
  assert.match(am.rows[2].value!, /^Release script: .* started by that script only\.$/);
  assert.match(am.rows[5].value!, /enter to edit The sample server .* deleted freely by the agent…$/);
});

// 0.16.27: Claude Code's /mcp (2.1.323) - fixtures mcp-*.ansi (names and paths replaced)
test('screen: /mcp list - a menu of servers only (no section headers, "↓ 8 more" or the help link among the rows)', () => {
  const d = parseDialog(fx('mcp-list.ansi'))!;
  assert.equal(d.kind, 'menu');
  assert.equal(d.question, 'Manage MCP servers');
  assert.deepEqual(d.options, []);
  assert.equal(d.rows.length, 10);
  assert.ok(d.rows.every(r => /^[✔◯⚠] /.test(r.label)), 'only server rows');
  assert.deepEqual(d.rows[0], { label: '✔ calendar-work', value: '5 tools', selected: true });
  assert.equal(d.rows[9].label, '✔ chat');
  assert.deepEqual(d.keys.map(k => k.key), ['Up', 'Down', 'Enter', 'Escape']);
});

test('screen: /mcp list taller than the window (config warnings above, footer cut off) - still a menu (Jarl, 13.11.2026)', () => {
  const s = parseScreen(fx('mcp-list-no-footer.ansi'));
  assert.equal(s.input.present, false);
  const d = s.dialog!;
  assert.ok(d, 'the open /mcp list is a dialog, not an idle session');
  assert.equal(d.kind, 'menu');
  assert.equal(d.question, 'Manage MCP servers');
  assert.equal(d.footer, null);
  assert.deepEqual(d.keys.map(k => k.key), ['Up', 'Down', 'Enter', 'Escape'], 'the keys of the /mcp footer');
  assert.equal(d.rows.find(r => r.selected)!.label, '✔ cloud-mcp');
  assert.ok(d.rows.every(r => /^[✔◯⚠] /.test(r.label)), 'no warnings, headers or count among the rows');
  assert.equal(d.rows.at(-1)!.label, '◯ computer-use');
  // the panel moves the cursor by the rows' distance: a row's index = the number of ↓ from the first server
  assert.equal(d.rows.findIndex(r => r.label === '✔ claude.ai Gmail') - d.rows.findIndex(r => r.selected), 13);
});

test('screen: /mcp server screen - numbered View tools / Reconnect / Disable, Esc goes back', () => {
  const d = parseDialog(fx('mcp-server.ansi'))!;
  assert.equal(d.kind, 'menu');
  assert.deepEqual(d.options.map(o => `${o.key}:${o.label}`), ['1:View tools', '2:Reconnect', '3:Disable']);
  // 0.16.28: the server's name is the question (the last line above the options, "Tools: 5 tools", was)
  assert.equal(d.question, 'Calendar-work MCP Server');
  assert.match(d.text, /^Status: +✔ connected/);
  assert.equal(d.keys.find(k => k.key === 'Escape')!.label, 'back');
});

test('screen: a "Manage MCP servers" line in the conversation is not a dialog', () => {
  const idle = fx('idle-draft.ansi');
  const lines = idle.split('\n');
  lines.splice(5, 0, '   Manage MCP servers', '   ❯ ✔ example   1 tool');
  assert.equal(parseDialog(lines.join('\n')), null, 'the input box is on screen');
});

// 0.16.28: other full-screen menus (Claude Code 2.1.323-2.1.325) are settings screens with rows, never one-key options
test('0.16.28: /config - tabs, rows "label value" (notes and "↓ N more" are no rows), the search box', () => {
  const d = parseDialog(fx('config-search.ansi'))!;
  assert.equal(d.kind, 'settings');
  assert.equal((d as any).family, 'config');
  assert.equal(d.question, 'Settings: Config');
  assert.deepEqual(d.tabs!.map(t => t.label), ['Status', 'Config', 'Usage', 'Stats']);
  assert.equal(d.tabs!.find(t => t.selected)!.label, 'Config');
  assert.deepEqual(d.rows[0], { label: 'Auto-compact', value: 'true', selected: true });
  assert.equal(d.rows.some(r => /can't be turned off|more$/.test(r.label)), false);
  assert.match(d.text, /Thinking can't be turned off/);
  assert.deepEqual(d.input, { kind: 'search', value: null, placeholder: 'Search settings…', focused: true });
  const l = parseDialog(fx('config-list.ansi'))!;
  assert.equal(l.rows.findIndex(r => r.selected), 1);
  assert.equal(l.input!.focused, false, '"/ to search": the agent gives the box the focus first');
  assert.deepEqual(l.keys.map(k => k.key), ['Enter', 'Space', 'Escape']);
  assert.equal(l.baseId, d.baseId);
});

test('0.16.28: /model - numbered models as rows, Enter = default for new sessions, "s" = this session only', () => {
  const d = parseDialog(fx('model-select.ansi'))!;
  assert.equal(d.kind, 'settings');
  assert.equal(d.question, 'Select model');
  assert.deepEqual(d.options, []);
  assert.deepEqual(d.rows.map(r => r.label), ['Default (recommended)', 'Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5 ✔', 'More models']);
  assert.equal(d.rows.findIndex(r => r.selected), 4);
  assert.deepEqual(d.keys.map(k => [k.key, k.label]), [['Enter', 'set as default'], ['s', 'use this session only'], ['Escape', 'cancel']]);
});

test('0.16.28: /resume - a conversation per title line, its "ago · branch · size" line as the value; Enter resumes', () => {
  const d = parseDialog(fx('resume-list.ansi'))!;
  assert.equal(d.kind, 'settings');
  assert.deepEqual(d.rows, [
    { label: 'Settings.local.json permissions file', value: '2 days ago · main · 445.2KB', selected: true },
    { label: 'Force push to main', value: '3 days ago · HEAD · 499KB', selected: false },
  ]);
  assert.equal(d.input!.focused, true, '"Type to search": typing goes straight into the box');
  assert.deepEqual(d.keys.map(k => k.key), ['Enter', 'Space', 'Escape']);
  const e = parseDialog(fx('resume-empty.ansi'))!;
  assert.deepEqual(e.rows, []);
  assert.match(e.text, /No conversations found/);
  assert.equal(e.keys.some(k => k.key === 'Enter'), false);
});

test('0.16.28: the project MCP servers prompt is seen (it was no dialog); an MCP server menu has its name as the question', () => {
  const d = parseDialog(fx('mcp-approve-project.ansi'))!;
  assert.equal(d.kind, 'settings');
  assert.equal(d.question, '2 new MCP servers found in this project');
  assert.deepEqual(d.rows.map(r => [r.label, r.selected]), [['[✔] sample-chat', true], ['[✔] sample-notes', false], ['Enable selected', false]]);
  assert.deepEqual(d.keys.map(k => [k.key, k.label]), [['Enter', 'confirm'], ['Space', 'select'], ['Escape', 'reject all']]);
  const s = parseDialog(fx('mcp-server-failed.ansi'))!;
  assert.equal(s.question, 'Sample-notes MCP Server');
  assert.deepEqual(s.options.map(o => o.label), ['Reconnect', 'Disable']);
  assert.match(s.text, /Status: +✘ failed/);
});
