// Reading the Antigravity CLI TUI screen (`tmux capture-pane -e`, agy 1.4.12; fixtures in agent/test-fixtures/agy):
// - input box: a "> text" line between two full-width "────" rules; an empty box shows nothing or a placeholder in
//   SGR 90 (bright black), e.g. "> Plan mode: research & plan only (shift+tab to cycle)"; typed text has no SGR 90;
// - footer below the box: "? for shortcuts" (idle) or "esc to cancel" (a turn runs, or a menu is open), on the right
//   "<mode> · <model> · <effort>" (no mode = default mode);
// - a running turn shows a braille spinner line above the box ("⡿  Generating...");
// - the echo of a sent message in the history sits below a SHORTER rule ("──…" of 60) - the input box rules are both
//   full width;
// - dialogs (folder trust, tool permissions) list options "> Yes, I trust this folder" / "  No, exit" or numbered
//   "> 1. Yes, run command" / "  4. No, cancel" above a footer "↑/↓ Navigate · enter Confirm" (permissions: "↑/↓
//   Navigate · tab Amend · ctrl+g edit/expand command"); the question above the options ("Run this command?"), the
//   request above it ("Requesting permission for:" + the command). The slash-command menu has the same footer but
//   lists "/commands". Only recognized one-time permission choices can be confirmed in the panel.
import { createHash } from 'node:crypto';
import { stripAnsi, type ParsedDialog, type InputBox } from '../screen.mjs';
import { EFFORTS } from '../recipe.mjs';
import { limitStopKind } from '../limitstop.mjs';

export interface AgyStatus { mode: string | null; model: string | null; effort: string | null }
export interface AgyScreen { input: InputBox; dialog: ParsedDialog | null; working: boolean; status: AgyStatus | null; footer: string | null; limitStop?: string | null; subagents?: number; tasks?: number; taskLabels?: string[]; survey?: boolean }

interface Ln { raw: string; plain: string }
const lines = (screen: string): Ln[] => screen.trimEnd().split('\n').map(raw => ({ raw, plain: stripAnsi(raw).trimEnd() }));
const isRule = (p: string) => /^\s*─{8,}\s*$/.test(p);
const ruleLen = (p: string) => p.trim().length;
const SPINNER = /^\s*[⠀-⣿]\s+\S/;
const NAV_FOOTER = /(↑\/↓|↑↓)\s*Navigate/;
/** A background task under the input box: "  ● [16:08:05] grep -rn ...", or the line counting the ones that do not fit. */
// 0.23.30: and a running subagent ("  ● Agent(self: Researcher 2) · Gemini 4 Neon  Searching web · 7m3s", "  ↓ 1 more")
const TASK_ROW = /^\s*(?:\S\s+\[\d{2}:\d{2}:\d{2}\]\s|\S\s+Agent\(|(?:…|\.\.\.|\+|↓)\s*\+?\d+\s+more\b)/;
/** 0.23.30: "auto · Gemini 4 Neon · high · 6 subagent(s)": agy's turn ended, its subagents still work and it resumes itself. */
const SUBAGENTS = /(?:^|\s·\s)(\d+) subagents?(?:\(s\))?(?:\s|$)/i;
/** 0.23.31: "· 6 task(s) · /tasks": background commands that run on after its turn (agy picks their results up itself). */
const TASKS = /(?:^|\s·\s)(\d+) tasks?(?:\(s\))?(?:\s|$)/i;

/** "plan · Gemini 3.8 Flash · low" -> {mode: plan, model: Gemini 3.8 Flash, effort: low}; null when not a status. */
export function parseAgyStatus(text: string): AgyStatus | null {
  // 0.16.13: notices agy appends at the end ("AI: Out of credits") are not part of the status
  // 0.18.31: and the count of background tasks ("auto · Gemini 4 Hydrogen · high · 1 task(s) · /tasks")
  const parts = text.split(/\s+·\s+/).map(x => x.trim()).filter(Boolean).filter(x => !/^\d+ (?:tasks?|subagents?)(?:\(s\))?$/i.test(x) && x !== '/tasks').filter((x, i, a) => !(i === a.length - 1 && i >= 2 && /^[A-Za-z ]{1,20}:\s/.test(x)));
  // agy 1.5.1 GPT-OSS uses "GPT-OSS 120B (Medium)" without a separate
  // effort column, optionally preceded by the execution mode.
  const inline = /^(.*?)\s+\((low|medium|high|xhigh|max)\)$/i.exec(parts[parts.length - 1] || '');
  if (inline && parts.length <= 2) parts.splice(parts.length - 1, 1, inline[1], inline[2]);
  if (parts.length < 2 || parts.length > 3) return null;
  const effort = parts[parts.length - 1].toLowerCase();
  if (!EFFORTS.includes(effort)) return null;
  const model = parts[parts.length - 2];
  const m = parts.length === 3 ? parts[0].toLowerCase() : null;
  const mode = m === null ? 'default' : /accept/.test(m) ? 'accept-edits' : /plan/.test(m) ? 'plan' : /auto/.test(m) ? 'auto' : m;
  return { mode, model, effort };
}

/** Input box: the last "> " line right below a rule, with the rule below it; draft null for an empty box or a placeholder. */
export function parseAgyInput(screen: string): InputBox & { top: number; bottom: number } {
  const L = lines(screen);
  const none = { present: false, draft: null, lines: 0, top: -1, bottom: -1 };
  let b = -1;
  for (let i = L.length - 1; i >= Math.max(0, L.length - 40); i--) if (isRule(L[i].plain)) { b = i; break; }
  if (b < 1) return none;
  let a = -1;
  for (let i = b - 1; i >= Math.max(0, b - 30); i--) if (isRule(L[i].plain)) { a = i; break; }
  // 0.18.31: running background tasks are listed between the input box and a second rule above the footer
  if (a > 0 && a + 1 < b && L.slice(a + 1, b).every(l => !l.plain.trim() || TASK_ROW.test(l.plain)) && L.slice(a + 1, b).some(l => TASK_ROW.test(l.plain))) {
    b = a;
    a = -1;
    for (let i = b - 1; i >= Math.max(0, b - 30); i--) if (isRule(L[i].plain)) { a = i; break; }
  }
  // both rules of the box are full width; a shorter rule above opens a history echo, not the box
  if (a < 0 || a + 1 >= b || Math.abs(ruleLen(L[a].plain) - ruleLen(L[b].plain)) > 2) return none;
  const first = L[a + 1];
  const m = /^>(?: (.*))?$/.exec(first.plain);
  if (!m) return none;
  // placeholder: the text after "> " starts in SGR 90 (bright black) or 2 (dim)
  const afterPrompt = first.raw.replace(/^(\x1b\[[0-9;]*m)*>(\x1b\[[0-9;]*m)*\s?/, '');
  const placeholder = /^\x1b\[(?:[0-9;]*;)?(?:90|2)m/.test(afterPrompt) && !!(m[1] || '').trim();
  const rows = [placeholder ? '' : (m[1] || '')];
  for (let i = a + 2; i < b; i++) rows.push(L[i].plain.replace(/^ {2}/, ''));
  const draft = rows.join('\n').trimEnd().trim();
  return { present: true, draft: draft || null, lines: b - a - 1, top: a, bottom: b };
}

/** 0.23.39: the box holds one long paste folded by agy: "[Pasted text #2 2951 chars]", "[Pasted text #1 +30 lines]" (agy 1.5.20). */
export const agyFoldedPaste = (draft: string) => /^\[Pasted text #\d+ (?:\d+ chars|\+\d+ lines)\]$/.test(draft.trim());

/**
 * 0.23.42: agy's own feedback survey ("How's the CLI experience so far? Help us improve:" + "[1] Good  [2] Fine  [3] Bad
 * [0] Skip") takes the place of the input box after a turn (agy 1.5.21). Row of the choices, or -1. Only as the last
 * thing above the footer: the same words in the conversation are not the survey.
 */
export function agySurveyRow(screen: string): number {
  const L = lines(screen);
  const full: number[] = [];
  for (let i = L.length - 1; i >= 0 && full.length < 3; i--) if (L[i].plain.trim() && !isRule(L[i].plain) && !TASK_ROW.test(L[i].plain)) full.push(i);
  for (const i of full.slice(0, 2)) {
    if (!/^\s*\[1\]\s+Good\s+\[2\]\s+Fine\s+\[3\]\s+Bad\s+\[0\]\s+Skip$/.test(L[i].plain)) continue;
    return i > 0 && /^\s*How's the CLI experience so far\?/.test(L[i - 1].plain) ? i : -1;
  }
  return -1;
}

/** A dialog with "> option" lines above a "↑/↓ Navigate · enter Confirm" footer (not the slash-command menu). */
export function parseAgyDialog(screen: string, inputTop = -1): ParsedDialog | null {
  const L = lines(screen);
  let f = -1;
  for (let i = L.length - 1; i >= 0; i--) if (NAV_FOOTER.test(L[i].plain)) { f = i; break; }
  if (f < 0) return null;
  // agy 1.5.0 first-run theme picker has a preview column and a [Next] button
  // between its options and navigation footer. It is not the normal contiguous
  // option list. Keep it read-only like other agy dialogs; never finish setup.
  const theme = L.findIndex(l => /^Choose your color scheme:\s*/.test(l.plain));
  const beforeFooter = L.slice(0, f).reverse().find(l => l.plain.trim())?.plain.trim();
  if (inputTop < 0 && theme >= 0 && theme < f && beforeFooter === '[Next]' && L.slice(0, theme).some(l => l.plain.trim() === 'Welcome to Antigravity CLI!')) {
    const choices = L.slice(theme + 1, f).map(l => l.plain.split(/[│╭╰]/)[0].trim()).filter(p => p && p !== '[Next]');
    if (choices.length && choices.some(p => p.startsWith('> '))) {
      const options = choices.map((p, i) => ({ key: String(i + 1), label: p.replace(/^>\s+/, ''), selected: p.startsWith('> '), needsText: true }));
      const id = createHash('sha1').update(JSON.stringify(['agy-setup-theme', options.map(o => o.label)])).digest('hex').slice(0, 16);
      return { kind: 'menu', id, baseId: id, question: 'Choose your color scheme', text: 'Antigravity CLI setup is waiting in the terminal.', options, rows: [], keys: [], footer: L[f].plain.trim() };
    }
  }
  let e = f - 1;
  while (e >= 0 && !L[e].plain.trim()) e--;
  const opts: { label: string; selected: boolean }[] = [];
  let s = e;
  for (; s >= 0; s--) {
    const p = L[s].plain;
    const mm = /^\s{0,4}(>|❯)\s+(\S.*)$/.exec(p) || /^\s{1,6}(\S.*)$/.exec(p);
    if (!p.trim() || isRule(p) || !mm) break;
    const sel = mm.length === 3;
    opts.unshift({ label: (sel ? mm[2] : mm[1]).trim(), selected: sel });
  }
  // 0.25.7: numbered options whose label wraps over several lines (a multi-line command in "always allow for commands
  // that start with ...") continue at column 0, which ends the walk above; read the whole block up to a blank line or a
  // rule and fold the continuation lines into the option above them
  if (!opts.some(o => o.selected)) {
    const block: string[] = [];
    let b = e;
    for (; b >= 0 && e - b < 60; b--) { const p = L[b].plain; if (!p.trim() || isRule(p)) break; block.unshift(p); }
    const optRe = /^\s{0,4}(?:(>|❯)\s+)?(\d{1,2}\.\s+\S.*)$/;
    const first = block.findIndex(p => optRe.test(p));
    const numbered: { label: string; selected: boolean }[] = [];
    if (first >= 0) for (const p of block.slice(first)) {
      const m = optRe.exec(p);
      if (m) numbered.push({ label: m[2].trim(), selected: !!m[1] });
      else numbered[numbered.length - 1].label += ' ' + p.trim();
    }
    if (numbered.length >= 2 && numbered.filter(o => o.selected).length === 1 && numbered.every((o, i) => o.label.startsWith(`${i + 1}.`))) {
      opts.splice(0, opts.length, ...numbered);
      s = b + 1 + first - 1;
    }
  }
  if (!opts.length || !opts.some(o => o.selected)) return null;
  // the slash-command menu below the input box lists /commands: not a dialog
  if (opts.every(o => o.label.startsWith('/')) || (inputTop >= 0 && f > inputTop && !opts.some(o => /^\d{1,2}\.\s/.test(o.label)))) return null;
  const above: string[] = [];
  for (let i = s; i >= 0; i--) {
    const p = L[i].plain;
    if (isRule(p)) break;
    above.unshift(p);
  }
  while (above.length && !above[0].trim()) above.shift();
  while (above.length && !above[above.length - 1].trim()) above.pop();
  let question: string | null = null;
  for (let i = above.length - 1; i >= 0; i--) if (/\?\s*$/.test(above[i])) { question = above[i].trim(); above.splice(i, 1); break; }
  const text = above.join('\n').trim();
  const all = `${question || ''}\n${text}`;
  const kind = /trust (the contents of )?this (project|folder)|trust the contents/i.test(all) ? 'trust' : /allow|permission|approve|run|execute|proceed|command|edit|write/i.test(all) ? 'permission' : 'menu';
  const options = opts.map((o, i) => {
    const num = /^(\d{1,2})\.\s+(.*)$/.exec(o.label);
    return { key: num ? num[1] : String(i + 1), label: (num ? num[2] : o.label).trim(), selected: o.selected, needsText: true };
  });
  const id = createHash('sha1').update(JSON.stringify([kind, question, text, options.map(o => o.label)])).digest('hex').slice(0, 16);
  return { kind, id, baseId: id, question, text, options, rows: [], keys: [], footer: L[f].plain.trim() };
}

/**
 * Only known one-time permission choices and (0.23.30) agy's "always allow ... in this conversation" for this
 * conversation; trust, setup and grants saved to settings.json stay in the terminal.
 */
export function agyPermissionChoices(d: ParsedDialog | null): { decision: 'yes' | 'no' | 'session'; key: string; label: string }[] {
  if (d?.kind !== 'permission') return [];
  const text = (d.text || '').trim();
  // What is being approved must be on the card. A command: its "Requesting permission for:" block, after the reason Auto
  // mode may put first (0.18.32). A file or MCP tool: agy's "Allow ...?" question with the file or tool above it;
  // 0.28.7: an edit of an existing file asks "Accept this file edit?" under the file and its diff.
  const command = /^(?:Reason:[\s\S]*?\n)?Requesting permission for:\s*\n\s*\S/.test(text);
  const named = /^(?:Allow\b.*|Accept this file edit)\?$/i.test((d.question || '').trim()) && !!text;
  if (!command && !named) return [];
  // only the one-time answers: "always" (for the conversation or saved to settings) stays in the terminal
  const once = (re: RegExp) => d.options.filter(o => re.test(o.label) && !/\balways\b/i.test(o.label));
  const yes = once(/^Yes,\s+\S/i);
  const no = once(/^No,\s+\S/i);
  if (yes.length !== 1 || no.length !== 1) return [];
  // 0.23.30: in auto mode agy still asks for every MCP tool call; "for this conversation" stops the repeats
  const conv = d.options.filter(o => /^Yes,.*\balways\b.*\bin this conversation\b/i.test(o.label) && !/settings\.json|persist/i.test(o.label));
  return [{ decision: 'yes', key: yes[0].key, label: yes[0].label }, ...(conv.length === 1 ? [{ decision: 'session' as const, key: conv[0].key, label: conv[0].label }] : []), { decision: 'no', key: no[0].key, label: no[0].label }];
}

/** 0.18.33: a message agy holds for the end of the turn: "▸ text (alt+m to send immediately)". */
export const agyQueuedRow = (screen: string) => lines(screen).some(l => /^\s*▸\s.*\(alt\+m to send immediately\)\s*$/.test(l.plain));

/**
 * 0.18.34: agy reports the end of credits or a quota only on its screen ("⚠ Your AI credits balance is too low to
 * continue." + "Error ID: ..."), not in the conversation log. It counts while it is the last thing above the input box:
 * a new message or step below it means the session went on.
 */
function agyLimitWarning(L: Ln[], inputTop: number): string | null {
  for (let i = inputTop - 1; i >= Math.max(0, inputTop - 10); i--) {
    const p = L[i].plain.trim();
    if (!p || isRule(L[i].plain) || /^Error ID:/i.test(p) || /^└\s*Tip:/.test(p)) continue;
    if (!p.startsWith('⚠')) return null;
    const t = p.replace(/^⚠\s*/, '');
    return limitStopKind(t) ? t : null;
  }
  return null;
}

/** The whole screen: input box, dialog, whether a turn runs, the footer status. */
export function parseAgyScreen(screen: string): AgyScreen {
  const L = lines(screen);
  const input = parseAgyInput(screen);
  const dialog = parseAgyDialog(screen, input.present ? input.top : -1);
  let footer: string | null = null, status: AgyStatus | null = null, working = false, subagents = 0, tasks = 0;
  const taskLabels: string[] = [];
  // 0.23.42: the survey stands where the input box was; the status line below it stays
  const surveyRow = input.present || dialog ? -1 : agySurveyRow(screen);
  const top = input.present ? input.top : surveyRow, bottom = input.present ? input.bottom : surveyRow;
  if (bottom >= 0) {
    for (let i = bottom + 1; i < L.length; i++) {
      const p = L[i].plain;
      if (!p.trim()) continue;
      const cols = p.trim().split(/\s{2,}/);
      const st = parseAgyStatus(cols[cols.length - 1]);
      if (st) { status = st; footer = cols.length > 1 ? cols[0] : null; const sa = SUBAGENTS.exec(cols[cols.length - 1]); subagents = sa ? Number(sa[1]) : 0; const tk = TASKS.exec(cols[cols.length - 1]); tasks = tk ? Number(tk[1]) : 0; }
    }
    const menuOpen = L.slice(bottom + 1).some(l => NAV_FOOTER.test(l.plain));
    const spinner = L.slice(Math.max(0, top - 4), top).some(l => SPINNER.test(l.plain));
    // 0.18.33: with a message queued in agy the footer says "Press up to edit queued messages" while the turn runs
    working = spinner || (!menuOpen && /^(?:esc to cancel|press up to edit queued)/i.test(footer || ''));
    // 0.23.30: subagents running after the turn: the session works (agy picks their results up by itself);
    // 0.23.41: background tasks (0.23.31: working too) are listed as background work of an idle session - with a dev
    // server left running, "working" hid whether agy took a message
    if (subagents > 0 && !menuOpen) working = true;
    if (tasks > 0) for (let i = bottom + 1; i < L.length && taskLabels.length < tasks; i++) {
      const m = /^\s*\S\s+\[\d{2}:\d{2}:\d{2}\]\s+(.*?)(?:\s+running)?\s*$/.exec(L[i].plain);
      if (m) taskLabels.push(m[1].slice(0, 160));
    }
  }
  // 0.18.32: a dialog replaces the input box, but the status line stays: the mode must not go blank exactly when agy asks
  if (dialog && !status) {
    const last = [...L].reverse().find(l => l.plain.trim());
    const cols = last ? last.plain.trim().split(/\s{2,}/) : [];
    if (cols.length > 1) status = parseAgyStatus(cols[cols.length - 1]);
  }
  const limitStop = input.present && !dialog && !working ? agyLimitWarning(L, input.top) : null;
  return { input: { present: input.present && !dialog, draft: input.present ? input.draft : null, lines: input.lines }, dialog, working: working && !dialog, status, footer, limitStop, ...(subagents ? { subagents } : {}), ...(tasks ? { tasks, taskLabels } : {}), ...(surveyRow >= 0 ? { survey: true } : {}) };
}
