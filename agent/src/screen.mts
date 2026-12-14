// Reading the Claude Code TUI screen (`tmux capture-pane -e`): the input box (draft) and open dialogs
// (permission, plan approval, AskUserQuestion, folder trust, menus with numbered options).
// Layout verified on 2.1.316 (fixtures in agent/test-fixtures/screens):
// - input box: a "❯ <text>" line (NBSP after the prompt sign) between two "────" lines, further draft lines
//   indented by two spaces; an empty draft shows a dimmed placeholder (SGR 2 = dim), e.g. ❯ Try "how does …";
// - a dialog replaces the input box: options "❯ 1. Yes" / "  2. …" (plain space), the question above the options,
//   footer "Esc to cancel · Tab to amend" or "Enter to select · ↑/↓ to navigate · Esc to cancel";
// - the echo of a user message in the history is "❯ " on background 237 (plain space, no option number);
// - settings dialogs (e.g. "Teach auto mode about your environment?", 2.1.317): title on top, rows "label   value"
//   without numbers, the ❯ cursor at one row, footer "←/→ to change · Enter to continue · Esc to cancel".
import { createHash } from 'node:crypto';

const SGR = /\x1b\[[0-9;:]*m/g;
const OTHER_ESC = /\x1b\][^\x07]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
export const stripAnsi = (s: string) => s.replace(SGR, '').replace(OTHER_ESC, '');

const isRule = (plain: string) => /^\s*[─━▔▁═╌]{8,}/.test(plain) || /^\s*[╭╰][─]+/.test(plain);
const OPTION = /^\s*(❯|›|>)?\s*(\d{1,2})\.\s+(.*\S)\s*$/;
/** Row with the cursor in a dialog without option numbers. */
const CURSOR_ROW = /^\s*(?:❯|›)\s+(\S.*)$/;
// 0.16.23: "Type to filter · Enter/↓ to select · ↑ to tabs · Esc to clear" - the /permissions search box with the focus
const FOOTER = /Esc to (cancel|go back|exit|close)|Enter(?:\/↓)? to (select|confirm|continue|submit|save)|to navigate|to change|to toggle|Type to filter|Esc to reject/i;

/** Keys named in a footer hint: "←/→ to change · Enter to continue · Esc to cancel". */
export function footerKeys(footer: string | null, letters = false): DialogKey[] {
  if (!footer) return [];
  const out: DialogKey[] = [];
  const add = (key: NavKey, label: string) => { if (!out.some(k => k.key === key)) out.push({ key, label }); };
  for (const part of footer.split(/\s+·\s+/)) {
    const m = /^(.+?)\s+to\s+(.+)$/i.exec(part.trim());
    if (!m) continue;
    const [, k, what] = m;
    const label = what.trim();
    // "Enter/↓ to select" names two keys; "↓ to select" only Down (0.16.23)
    for (const x of k.split('/').map(t => t.trim())) {
      if (/^enter$/i.test(x)) add('Enter', label);
      else if (/^esc(ape)?$/i.test(x)) add('Escape', label);
      else if (/^tab$/i.test(x)) add('Tab', label);
      else if (/^space$/i.test(x)) add('Space', label);
      else if (/^(←|left)$/i.test(x)) add('Left', label);
      else if (/^(→|right)$/i.test(x)) add('Right', label);
      else if (/^(↑|up)$/i.test(x)) add('Up', label);
      else if (/^(↓|down)$/i.test(x)) add('Down', label);
      else if (/←|→/.test(x)) { add('Left', label); add('Right', label); }
      else if (/↑|↓/.test(x)) { add('Up', label); add('Down', label); }
      // 0.16.28: a letter key a settings screen names ("s to use this session only" in /model) - only when asked for
      else if (letters && /^[a-z]$/.test(x)) add(x as NavKey, label);
    }
  }
  return out;
}
/** Options that cannot be picked with one key from the panel (they need typed text in the terminal). */
const NEEDS_TEXT = /^(Type something|Chat about this|Tell Claude what to change|No, and tell Claude|Other)\b/i;

/** preview: 0.16.10 - the text Claude Code draws in a frame next to the options for the highlighted one (an
 *  AskUserQuestion option with `preview`), cut to the terminal's width */
export interface DialogOption { key: string; label: string; description?: string; selected: boolean; needsText?: boolean; preview?: string }
/** Row of a dialog without option numbers (settings, pickers): moved to with ↑/↓, value changed with ←/→.
 *  num: 0.16.23 - the row's number on a /permissions list ("3. Bash(npm test:*)"); the panel never sends it as a key. */
export interface DialogRow { label: string; value?: string; selected: boolean; num?: number }
/** 0.16.23: a tab of a tabbed settings screen (/permissions: Recently blocked, Allow, Ask, Deny, Auto mode, Workspace). */
export interface DialogTab { label: string; selected: boolean }
/**
 * 0.16.23: a text field on a settings screen (the /permissions search box, "Enter permission rule…", "Directory
 * path…"). value null = empty (the TUI shows its dimmed placeholder).
 */
export interface DialogInput { kind: 'search' | 'text'; value: string | null; placeholder: string | null; focused: boolean }
/** Navigation keys the panel may send to an open dialog (tmux key names). */
export const NAV_KEYS = ['Up', 'Down', 'Left', 'Right', 'Enter', 'Escape', 'Tab', 'Space'] as const;
export type NavKey = typeof NAV_KEYS[number];
/** Key from the dialog footer hint, e.g. Enter "continue", Escape "cancel". */
/** key: a NAV_KEYS name, or (0.16.28) a single lowercase letter a settings screen's footer names */
export interface DialogKey { key: NavKey; label: string }
export interface ParsedDialog {
  /** permission | plan | question | trust | menu | settings (0.16.23: /permissions - never a tool permission request) */
  kind: string;
  /** settings (0.16.28): which menu - permissions, config, model, resume, mcp-approve */
  family?: string;
  /** settings: the screen's tabs (empty on its sub-screens) */
  tabs?: DialogTab[];
  /** settings: a text field the panel may type into */
  input?: DialogInput | null;
  /** dialog fingerprint (question + options) - a panel answer must pass it, so it never hits another dialog */
  id: string;
  question: string | null;
  /** dialog text above the question (e.g. "Bash command", the command, the plan) - shown in the panel */
  text: string;
  options: DialogOption[];
  /** rows of a dialog without numbered options (empty when there are numbered options) */
  rows: DialogRow[];
  /** keys named in the footer hint */
  keys: DialogKey[];
  /** fingerprint without row values and cursor: stays the same while the user moves around the dialog */
  baseId: string;
  footer: string | null;
}
/** `shell`: the box is in Claude Code shell mode ("!" prompt, 0.15.2) - text sent now runs as a shell command. */
export interface InputBox { present: boolean; draft: string | null; lines: number; shell?: boolean }
/**
 * Background work listed under the input box (0.15.3): Claude Code 2.1.31x shows "⏺ main" and one row per agent that
 * still runs, e.g. "◯ general-purpose  Reviewing sample tests    0m 5s · ↓ 1.0k tokens" - also after the main turn
 * ended (an Agent call with run_in_background). 0.23.35: also the footer's counter of other background work ("1 shell",
 * "2 shells, 1 monitor", "1 background task"), one entry per item, without a label and a time.
 */
export interface BackgroundTask { kind: 'agent' | 'shell' | 'monitor' | 'workflow' | 'task'; name: string; label: string; elapsed: string | null; elapsedSec: number | null; tokens: string | null }
/** diffPanel: 0.16.20 - Claude Code's diff panel ("N files changed … source: Current ▾") open on the right */
export interface ScreenState { input: InputBox; dialog: ParsedDialog | null; background?: BackgroundTask[]; diffPanel?: boolean }

interface Ln { raw: string; plain: string }

/**
 * Column of a side panel on the right (Claude Code's diff / file panel, 2.1.317): a '│' at the same column in most
 * of the lines, right of a third of the width. -1 = none. Everything from that column on is not the main screen.
 */
export function sidePanelColumn(plain: string[]): number {
  const lines = plain.slice(-60).filter(l => l.length > 40);
  if (lines.length < 8) return -1;
  const count = new Map<number, number>();
  for (const l of lines) {
    const seen = new Set<number>();
    for (let i = l.indexOf('│'); i !== -1; i = l.indexOf('│', i + 1)) if (!seen.has(i)) { seen.add(i); count.set(i, (count.get(i) || 0) + 1); }
  }
  const width = Math.max(...lines.map(l => l.length));
  let best = -1, bestN = 0;
  for (const [i, n] of count) if (i > width / 3 && n > bestN) { best = i; bestN = n; }
  return bestN >= lines.length * 0.6 ? best : -1;
}

function splitLines(screen: string): Ln[] {
  let raw = screen.trimEnd().split('\n');
  // a side panel on the right: cut every line at its column (plain and ANSI lines alike)
  const col = sidePanelColumn(raw.map(r => stripAnsi(r)));
  if (col > 0) raw = raw.map(r => cutAtColumn(r, col));
  // the right edge of the TUI side panel ("…   │" at the end of each line) is not content
  return raw.map(r => ({ raw: r, plain: stripAnsi(r).trimEnd().replace(/\s{2,}│$/, '').replace(/^│$/, '').trimEnd() }));
}

/** A line cut at a visible column; ANSI sequences do not count as columns and are kept. */
function cutAtColumn(line: string, col: number): string {
  let out = '', vis = 0;
  const re = /\x1b\[[0-9;:]*m|\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/y;
  for (let i = 0; i < line.length;) {
    re.lastIndex = i;
    const m = re.exec(line);
    if (m) { out += m[0]; i += m[0].length; continue; }
    if (vis >= col) break;
    const cp = line.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    out += ch; i += ch.length; vis++;
  }
  return out.trimEnd();
}

/** Input box: the last "❯ " line (or the older framed "│ > …" layout) near the bottom of the screen. */
export function parseInput(screen: string): InputBox {
  const L = splitLines(screen);
  const from = Math.max(0, L.length - 25);
  for (let i = L.length - 1; i >= from; i--) {
    const p = L[i].plain;
    let m = /^\s*❯ (.*)$/.exec(p) || /^\s*❯$/.exec(p);
    let legacy = false;
    if (!m) {
      // older framed layout: "│ > text │"
      const mm = /^\s*│\s*(?:❯|>)\s?(.*?)\s*│?\s*$/.exec(p);
      if (mm && i > 0 && /^\s*╭/.test(L[i - 1].plain)) { m = mm; legacy = true; }
    }
    if (!m) {
      // "❯" without NBSP right below a horizontal rule and not as a menu option
      if (/^❯(\s.*)?$/.test(p) && !OPTION.test(p) && i > 0 && isRule(L[i - 1].plain)) m = /^❯\s?(.*)$/.exec(p);
    }
    // shell mode (a draft starting with "!"): the prompt sign is "!" + NBSP right below the rule (0.15.2)
    let shell = false;
    if (!m && i > 0 && isRule(L[i - 1].plain)) {
      const mm = /^!\u00a0(.*)$/.exec(p) || /^!$/.exec(p);
      if (mm) { m = mm; shell = true; }
    }
    if (!m) continue;
    // a dimmed placeholder (SGR 2) right after the prompt sign = empty draft; 0.24.3: Claude Code 2.1.334 draws its
    // cursor as one inverse cell (SGR 7) on the placeholder's first letter (❯ ␛[7mT␛[0;2mry "…") - still a placeholder
    const sign = shell ? '!' : '❯';
    const afterPrompt = L[i].raw.split(sign).slice(1).join(sign);
    const placeholder = /^ ?\s?(\x1b\[[0-9;]*m)*(?:\x1b\[7m[^\x1b](\x1b\[[0-9;]*m)*?)?\x1b\[(?:[0-9;]*;)?2(?:;[0-9;]*)?m/.test(afterPrompt);
    const parts: string[] = [placeholder ? '' : (m[1] ?? '')];
    let n = 1;
    for (let j = i + 1; j < L.length; j++) {
      const q = L[j].plain;
      if (isRule(q) || /^\s*╰/.test(q)) break;
      if (legacy) { const mm = /^\s*│\s?(.*?)\s*│?\s*$/.exec(q); if (!mm) break; parts.push(mm[1]); n++; continue; }
      if (!/^ {2}/.test(q) && q.trim()) break;
      parts.push(q.replace(/^ {2}/, ''));
      n++;
    }
    const text = parts.join('\n').trimEnd().replace(/^\s+/, '');
    if (shell) return { present: true, draft: text.length ? `! ${text}` : null, lines: n, shell: true };
    return { present: true, draft: text.length ? text : null, lines: n };
  }
  return { present: false, draft: null, lines: 0 };
}

/** Open dialog (when there is no input box on screen). null = no dialog. */
/**
 * 0.16.10: an option's preview drawn in a frame to the right of the options (┌ │ └ in one column, two or more spaces
 * after the options). Without this the frame's lines were glued to the option labels ("Send   ┌────", "Not yet   │ To:
 * …") and the preview's text became the last option's description. Returns the lines with the frame cut off (and the
 * hint under it, e.g. "Notes: press n to add notes") and the frame's text, or null when there is no such frame.
 */
function splitPreviewColumn(L: Ln[], from: number): { lines: Ln[]; preview: string; top: number } | null {
  // the visible text of a line (plain drops a lone "│" at the end - an empty row of the frame)
  const V = L.map(l => stripAnsi(l.raw).trimEnd());
  for (let i = from; i < L.length; i++) {
    const p = V[i];
    const c = p.indexOf('┌');
    // the frame starts on an option line or right under one, after a gap
    if (c < 6 || !/\S\s{2,}$|^\s+$/.test(p.slice(0, c)) || !/^┌─{3,}/.test(p.slice(c))) continue;
    let bottom = -1;
    for (let j = i + 1; j < L.length && j < i + 200; j++) {
      const ch = V[j][c];
      if (ch === '└') { bottom = j; break; }
      if (ch !== '│') break;
      const left = V[j].slice(0, c);
      if (left.trim() && !/\s{2,}$/.test(left)) break;
    }
    if (bottom < 0) continue;
    const text = V.slice(i + 1, bottom).map(v => v.slice(c + 1).replace(/^ /, '').replace(/\s*│$/, '').trimEnd());
    while (text.length && !text[text.length - 1]) text.pop();
    while (text.length && !text[0]) text.shift();
    const lines = L.map((l, k) => {
      const cut = (k >= i && k <= bottom) || (k > bottom && k <= bottom + 3 && !V[k].slice(0, c).trim());
      return cut ? { ...l, plain: V[k].slice(0, c).trimEnd() } : l;
    });
    return { lines, preview: text.join('\n'), top: i };
  }
  return null;
}

const fingerprint = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);

/**
 * 0.16.23: Claude Code's /permissions screen (2.1.322). The header "Permissions" with the tabs "Recently blocked   Allow
 * Ask   Deny   Auto mode   Workspace" (the current one drawn on a background or in reverse video), a line about the tab,
 * a search box, then a numbered list ("❯ 2.  Bash(npm test:*)", "↓ 10. Edit" when more are below), footer "←/→ to
 * switch · ↓ to select · Esc to cancel" (or "↑/↓ to navigate · Enter to select · ←/→ to switch · Esc to cancel" with
 * the cursor in the list). Its sub-screens: "Add allow|ask|deny permission rule" (a text field "Enter permission
 * rule…", then "Where should this rule be saved?" with numbered places), "Delete denied tool?" (Yes / No), "Add
 * directory to workspace" (a text field "Directory path…"), "Remove directory from workspace?" (Yes / No), "Add auto
 * mode rule" (numbered kinds), then "Add soft allow rule" (a text field "Enter rule…", "Enter to save").
 * The word "Permissions" made all of them a tool "permission" dialog: the list rows became one-key answers (a digit -
 * on "Recently blocked" the row's approval) and the panel showed no key bar, no tabs and no text field.
 */
const PERMS_TABS = /^\s*(?:Permissions\s+)?Recently blocked\s{2,}Allow\s{2,}Ask\s{2,}Deny\b/;
const PERMS_TITLE = /^(Add (allow|ask|deny) permission rules?|Add directory to workspace|Remove directory from workspace\?|Delete (allowed|denied|ask|asked) [^?]{1,40}\?|Add auto mode rule|(Add|Edit|Delete) (soft allow|soft deny|hard deny|environment)\b[^.]{0,40})$/;
const SETTINGS_ROW = /^(\s*)(?:(❯|›)\s*)?(?:[↑↓]\s*)?(\d{1,3})\.\s+(.*\S)\s*$/;

/** For each UTF-16 unit of the visible text: drawn highlighted (reverse video or a background colour)? */
function highlighted(raw: string): boolean[] {
  const out: boolean[] = [];
  let inv = false, bg = false;
  const re = /\x1b\[([0-9;:]*)m|\x1b\][^\x07]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/y;
  for (let i = 0; i < raw.length;) {
    re.lastIndex = i;
    const m = re.exec(raw);
    if (m) {
      if (m[1] !== undefined) {
        const ps = m[1] === '' ? [0] : m[1].split(/[;:]/).map(Number);
        for (let k = 0; k < ps.length; k++) {
          const p = ps[k];
          const skip = () => { k += ps[k + 1] === 5 ? 2 : ps[k + 1] === 2 ? 4 : 0; };
          if (p === 0) { inv = false; bg = false; }
          else if (p === 7) inv = true;
          else if (p === 27) inv = false;
          else if (p === 49) bg = false;
          else if ((p >= 40 && p <= 47) || (p >= 100 && p <= 107)) bg = true;
          else if (p === 48) { bg = true; skip(); }
          else if (p === 38 || p === 58) skip();
        }
      }
      i += m[0].length;
      continue;
    }
    const n = String.fromCodePoint(raw.codePointAt(i)!).length;
    for (let k = 0; k < n; k++) out.push(inv || bg);
    i += n;
  }
  return out;
}

/** Tabs of the /permissions header: labels split by two or more spaces, the title "Permissions" left out. */
function parseTabs(line: Ln): DialogTab[] {
  const vis = stripAnsi(line.raw);
  const hi = highlighted(line.raw);
  const tabs: DialogTab[] = [];
  const re = /\S+(?: \S+)*/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(vis))) {
    if (!tabs.length && m[0] === 'Permissions' && !hi[m.index]) continue;
    tabs.push({ label: m[0], selected: !!hi[m.index] });
  }
  return tabs;
}

/** A text field drawn as "│ text │" in a box; a dimmed text (SGR 2) or the grey "⌕ Search…" is the placeholder. */
function boxInput(raw: string, content: string): DialogInput {
  const search = content.startsWith('⌕');
  const body = (search ? content.replace(/^⌕\s*/, '') : content).trim();
  const inner = raw.slice(raw.indexOf('│') + 1);
  const dim = /^(?:\s|\x1b\[[0-9;:]*m)*?\x1b\[(?:[0-9;]*;)?2(?:;[0-9;]*)?m/.test(inner);
  const placeholder = !body || dim || (search && /^Search( \w+)?…?$/.test(body));
  return { kind: search ? 'search' : 'text', value: placeholder ? null : body, placeholder: placeholder && body ? body : null, focused: !search };
}

/**
 * 0.16.28: other full-screen menus of Claude Code (2.1.323-2.1.325) read the same way: /config ("Settings  Status
 * Config  Usage  Stats" tabs, rows "label   value", a search box), /model ("Select model": numbered models - Enter makes
 * the pick the default for new sessions, "s" uses it in this session only - and "▸ More models"), /resume ("Resume
 * session": a title line per conversation with "2 days ago · main · 445KB" under it, a search box you type into right
 * away) and the project MCP servers prompt ("2 new MCP servers found in this project": [✔] rows, Space toggles, Esc
 * rejects all). None of them is a permission request; their rows are never picked with a digit.
 */
type Family = 'permissions' | 'config' | 'model' | 'resume' | 'mcp-approve';
const CONFIG_TABS = /^\s*Settings\s{2,}Status\s{2,}Config\s{2,}Usage\b/;
const FAMILY_TITLE: [Family, RegExp][] = [['model', /^Select model$/], ['resume', /^Resume session$/], ['mcp-approve', /^\d+ new MCP servers? found in this project$/]];
const SUBMENU_ROW = /^\s*(?:(❯|›)\s*)?▸\s+(\S.*)$/;
const SCROLL_HINT = /^[↑↓]\s+\d+\s+more\b/;
const AGO = /^(\d+\s+(second|minute|hour|day|week|month|year)s?\s+ago|just now|yesterday)\b/i;

function parseSettings(L: Ln[], footerIdx: number): ParsedDialog | null {
  if (footerIdx < 0) return null;
  // the screen starts below the full-width rule (▔▔▔ under the conversation)
  let start = Math.max(0, footerIdx - 120);
  for (let i = footerIdx - 1; i >= start; i--) if (/^[─━▔]{20,}/.test(L[i].plain.trim())) { start = i + 1; break; }
  const region = L.slice(start, footerIdx);
  const first = region.findIndex(l => l.plain.trim());
  if (first < 0) return null;
  const head = region[first].plain.trim();
  const configTabs = CONFIG_TABS.test(region[first].plain);
  const tabbed = PERMS_TABS.test(region[first].plain) || configTabs;
  // only the screen's first line counts: a command or a file shown in a real permission dialog is never its title
  const family: Family | null = configTabs ? 'config' : tabbed || PERMS_TITLE.test(head) ? 'permissions' : FAMILY_TITLE.find(([, re]) => re.test(head))?.[0] ?? null;
  if (!family) return null;
  const tabs = tabbed ? parseTabs(region[first]).filter(t => !(t.label === 'Settings' && configTabs && !t.selected)) : [];
  const numbered = region.some(l => SETTINGS_ROW.test(l.plain));
  // rows without numbers (Yes / No): the block of lines around the ❯ cursor
  let b0 = -1, b1 = -1;
  if (!numbered && family !== 'config' && family !== 'resume') {
    const c = region.findIndex((l, i) => i > first && CURSOR_ROW.test(l.plain));
    if (c >= 0) {
      b0 = c; b1 = c;
      while (b0 - 1 > first && region[b0 - 1].plain.trim() && !/[│╭╰]/.test(region[b0 - 1].plain)) b0--;
      while (b1 + 1 < region.length && region[b1 + 1].plain.trim() && !/[│╭╰]/.test(region[b1 + 1].plain)) b1++;
    }
  }
  const split = (body: string, selected: boolean, num?: number): DialogRow => {
    const [label, ...rest] = body.trim().split(/\s{2,}/);
    return { label, ...(rest.length ? { value: rest.join('  ') } : {}), selected, ...(num !== undefined ? { num } : {}) };
  };
  const rows: DialogRow[] = [];
  const text: string[] = [];
  let input: DialogInput | null = null;
  let last: { row: DialogRow; indent: number } | null = null;
  for (let i = first + 1; i < region.length; i++) {
    const { raw, plain } = region[i];
    const t = plain.trim();
    if (!t) { last = null; continue; }
    if (/^[╭╰]/.test(t) || /^╌{8,}$/.test(t)) continue; // box edges, the frame of a row's details (Recently blocked)
    if (/^│/.test(t)) { input = boxInput(raw, t.replace(/^│\s?/, '').replace(/\s*│$/, '')); continue; }
    if (SCROLL_HINT.test(t)) continue; // "↓ 12 more": not a row the cursor stops at
    const cur = CURSOR_ROW.exec(plain);
    // /config: a setting is "label   value" (a note such as "Thinking can't be turned off for …" is not a row)
    if (family === 'config' && (cur || /\S\s{2,}\S/.test(t))) { rows.push(split(cur ? cur[1] : t, !!cur)); continue; }
    // /resume: a conversation is a title line with its "2 days ago · branch · size" line under it
    if (family === 'resume') {
      if (AGO.test(t)) continue;
      const nx = region.slice(i + 1).find(l => l.plain.trim());
      if (nx && AGO.test(nx.plain.trim())) { rows.push({ label: (cur ? cur[1] : t).trim(), value: nx.plain.trim(), selected: !!cur }); continue; }
    }
    const mo = SUBMENU_ROW.exec(plain);
    if (mo) { rows.push({ label: mo[2].trim(), selected: !!mo[1] }); continue; }
    if (i >= b0 && i <= b1 && b0 >= 0) { const c = CURSOR_ROW.exec(plain); rows.push(split(c ? c[1] : t, !!c)); continue; }
    const m = SETTINGS_ROW.exec(plain);
    if (m) {
      const row = split(m[4], !!m[2], Number(m[3]));
      rows.push(row);
      last = { row, indent: m[1].length };
      continue;
    }
    // a row's further lines (auto mode rules wrap under the rule's text)
    if (last && plain.length - plain.trimStart().length > last.indent + 4) { last.row.value = last.row.value ? `${last.row.value} ${t}` : t; continue; }
    last = null;
    text.push(t);
  }
  // the search box takes typed text only with the focus ("/" gives it; footer "Type to filter")
  const footer = L[footerIdx].plain.trim();
  // /resume: "Type to search" - typing goes straight into the box
  if (input?.kind === 'search') input.focused = /Type to (filter|search)/i.test(footer);
  const sel = tabs.find(x => x.selected);
  const question = tabbed ? `${configTabs ? 'Settings' : 'Permissions'}${sel ? `: ${sel.label}` : ''}` : head;
  const body = text.join('\n').slice(0, 4000);
  const keys = footerKeys(footer, family === 'model');
  // Enter picks the highlighted row although these footers do not name it: /resume (the conversation), the project MCP
  // servers prompt ("Enable selected")
  if ((family === 'resume' && rows.length) || family === 'mcp-approve') if (!keys.some(k => k.key === 'Enter')) keys.unshift({ key: 'Enter', label: family === 'resume' ? 'resume' : 'confirm' });
  return {
    kind: 'settings', family, question, text: body, options: [], rows, tabs, input, keys, footer,
    id: fingerprint(['settings', question, body, rows, tabs, input]),
    // the same for every screen of one menu: moving between tabs and sub-screens does not "close" the dialog
    baseId: fingerprint(['settings', family]),
  };
}

export function parseDialog(screen: string): ParsedDialog | null {
  if (parseInput(screen).present) return null;
  // 0.16.9: blank rows at the bottom do not count - a window left enlarged (800 rows) drew the dialog in the middle with
  // hundreds of empty rows under it, and the dialog was not seen (6.11.2026)
  const L0 = splitLines(screen);
  let end = L0.length;
  while (end > 0 && !L0[end - 1].plain.trim()) end--;
  let L = L0.slice(0, end);
  const from = Math.max(0, L.length - 45);
  const pv = splitPreviewColumn(L, from);
  if (pv) L = pv.lines;
  // options: a block of numbered lines with the ❯ cursor at one of them
  let cursorAt = -1;
  for (let i = L.length - 1; i >= from; i--) { const m = OPTION.exec(L[i].plain); if (m && m[1]) { cursorAt = i; break; } }
  const footerIdx = (() => { for (let i = L.length - 1; i >= from; i--) if (FOOTER.test(L[i].plain)) return i; return -1; })();
  // 0.16.27: the /mcp list (see MCP_MENU) - also without its footer; then the rows end at the screen's last line
  const mcpTitle = cursorAt < 0 ? mcpMenuTitle(L) : -1;
  if (cursorAt < 0 && footerIdx < 0 && mcpTitle < 0) return null;
  // 0.16.23: the /permissions screens are settings, not a tool permission request (see parseSettings)
  const settings = parseSettings(L, footerIdx);
  if (settings) return settings;
  // no numbered options: rows with a ❯ cursor above the footer (settings dialog, picker)
  const rows: DialogRow[] = [];
  let rowsStart = -1;
  const rowsEnd = footerIdx >= 0 ? footerIdx : mcpTitle >= 0 ? L.length : -1;
  if (cursorAt < 0 && rowsEnd >= 0) {
    let cur = -1;
    const stop = mcpTitle >= 0 ? mcpTitle : from;
    for (let i = rowsEnd - 1; i >= stop; i--) { const p = L[i].plain; if (isRule(p)) break; if (CURSOR_ROW.test(p)) { cur = i; break; } }
    if (cur >= 0) {
      rowsStart = cur;
      // the /mcp list: from its title down - its sections are split by blank lines
      if (mcpTitle >= 0) rowsStart = mcpTitle + 1;
      else for (let i = cur - 1; i >= from; i--) { const p = L[i].plain; if (!p.trim() || isRule(p)) break; rowsStart = i; }
      const picked: { row: DialogRow; plain: string }[] = [];
      for (let i = rowsStart; i < rowsEnd; i++) {
        const p = L[i].plain;
        if (!p.trim()) continue;
        if (isRule(p)) break;
        const m = CURSOR_ROW.exec(p);
        const body = (m ? m[1] : p).trim();
        const [label, ...rest] = body.split(/\s{2,}/);
        picked.push({ row: { label, ...(rest.length ? { value: rest.join('  ') } : {}), selected: !!m }, plain: body });
      }
      // 0.16.27: a list whose entries start with a status sign (/mcp: "✔ gmail  19 tools", "◯ computer-use") - section
      // headers ("User MCPs (…)", "claude.ai"), the count line ("22 servers"), "↓ 8 more" and the help link are not
      // rows: the cursor never stops there, so a click on a row below them sent too many ↓ and picked another server
      const status = picked.find(x => x.row.selected && STATUS_ROW.test(x.plain));
      for (const x of picked) {
        if (MORE_ROW.test(x.plain)) continue;
        if (status && !STATUS_ROW.test(x.plain)) continue;
        rows.push(x.row);
      }
    }
  }
  const options: DialogOption[] = [];
  let firstOpt = cursorAt;
  if (cursorAt >= 0) {
    // up and down from the cursor: options, descriptions (indented deeper), horizontal rules between options
    let start = cursorAt;
    for (let i = cursorAt - 1; i >= from; i--) {
      const p = L[i].plain;
      if (OPTION.test(p)) { start = i; continue; }
      if (!p.trim() || isRule(p)) break;
      // description under an option (indented) - only when another option is above
      if (/^\s{4,}\S/.test(p) && i > from && (OPTION.test(L[i - 1].plain) || /^\s{4,}\S/.test(L[i - 1].plain))) continue;
      break;
    }
    firstOpt = start;
    let cur: DialogOption | null = null;
    for (let i = start; i < L.length; i++) {
      const p = L[i].plain;
      const m = OPTION.exec(p);
      if (m) {
        const label = m[3].trim();
        cur = { key: m[2], label, selected: !!m[1], ...(NEEDS_TEXT.test(label) ? { needsText: true } : {}) };
        options.push(cur);
        continue;
      }
      if (isRule(p) || !p.trim()) continue;
      if (/Esc to cancel|Enter to select|Enter to confirm|to navigate|ctrl\+g to edit/i.test(p)) break;
      if (cur && /^\s{4,}\S/.test(p)) { cur.description = cur.description ? `${cur.description} ${p.trim()}` : p.trim(); continue; }
      break;
    }
  }
  // question and dialog text: lines above the options up to the nearest horizontal rule that starts the dialog
  const top = mcpTitle >= 0 ? mcpTitle + 1 : firstOpt >= 0 ? firstOpt : rowsStart >= 0 ? rowsStart : footerIdx;
  const above: string[] = [];
  // long commands make long dialogs: look up to 90 lines above the options for the rule that starts the dialog
  let breakAt = Math.max(0, top - 90);
  for (let i = top - 1; i >= Math.max(0, top - 90); i--) {
    const p = L[i].plain;
    if (/^[─━▔]{20,}/.test(p.trim()) && !/^[╌]/.test(p.trim())) {
      // a full-width horizontal rule starts the dialog; ╌ frames inside (the command, the plan) are skipped
      if (above.length) { breakAt = i; break; }
      continue;
    }
    // ╌ frames (the command, the hook's message) stay as a "╌" marker line: the panel splits the text into sections
    if (/^\s*[╌]{8,}/.test(p)) { if (above.length && above[0] !== '╌') above.unshift('╌'); continue; }
    above.unshift(p.trim());
  }
  // plan dialog: the plan text is above the horizontal rule with the question ("Ready to code?" … plan … ────, question, options)
  if (/plan/i.test(above.join(' ')) && /proceed/i.test(above.join(' '))) {
    const startAt = breakAt;
    const extra: string[] = [];
    for (let i = startAt - 1; i >= Math.max(0, startAt - 60); i--) {
      const p = L[i].plain;
      if (/^[─━▔]{20,}/.test(p.trim()) && !/^[╌]/.test(p.trim())) break;
      if (/^\s*[╌]{8,}/.test(p)) continue;
      extra.unshift(p.trim());
    }
    above.unshift(...extra);
  }
  while (above.length && !above[0]) above.shift();
  // 0.16.10: next to a preview the question is drawn with a bar on the left ("│ Which draft…")
  const nonEmpty = above.filter(Boolean).map(a => a.replace(/^│\s+/, ''));
  // the TUI's own placeholder for an option without a preview is not a preview (0.16.14)
  if (pv && pv.preview && !/^\s*No preview available\s*$/i.test(pv.preview)) { const o = options.find(x => x.selected) || options[0]; if (o) o.preview = pv.preview.slice(0, 8000); }
  // numbered options: the question is right above them; rows: the title is on top, the explanation below it
  const titleFirst = rows.length > 0;
  // 0.16.14: a long question wraps over several lines - its last block (the lines right above the options, up to a blank
  // line) is the question when it is drawn with the bar next to a preview or under a question header (☐); only its last
  // line was taken ("4.11). Send the draft?") and the start of the question went into the text above
  let qLines = 1;
  if (!titleFirst) {
    let end = above.length;
    while (end > 0 && !above[end - 1]) end--;
    let n = 0;
    for (let i = end - 1; i >= 0 && above[i] && !/^\s*(☐|☒|✔)/.test(above[i]); i--) n++; // the question header (☐ Drafts) is not the question
    const block = above.slice(end - n, end);
    if (n > 1 && (block.every(l => /^│/.test(l)) || above.some(l => /^☐|☒/.test(l)))) qLines = n;
  }
  // the /mcp list: its title is the question, config warnings drawn above it ("Server X is defined in multiple scopes…") the text
  // 0.16.28: a server's menu ("Calendar MCP Server", status, command, then View tools / Reconnect / Disable): its first line
  // is the question - the last line above the options ("Tools: 5 tools", "Config location: …") was taken for it
  const mcpQ = mcpTitle >= 0 ? nonEmpty.findIndex(l => MCP_MENU.test(l)) : options.length && /\S MCP Server$/.test(nonEmpty[0] || '') ? 0 : -1;
  const question = mcpQ >= 0 ? nonEmpty[mcpQ] : nonEmpty.length ? (titleFirst ? nonEmpty[0] : nonEmpty.slice(-qLines).join(' ').replace(/\s+/g, ' ').trim()) : null;
  const text = (mcpQ >= 0 ? nonEmpty.filter((_, i) => i !== mcpQ) : titleFirst ? nonEmpty.slice(1) : nonEmpty.slice(0, -qLines)).join('\n').slice(0, 4000);
  const footer = footerIdx >= 0 ? L[footerIdx].plain.trim() : null;
  const all = `${text}\n${question || ''}`;
  let kind = 'menu';
  if (/trust (this|the files in this) folder|Do you trust|one you trust/i.test(all)) kind = 'trust';
  else if (/plan/i.test(all) && /proceed|Ready to code/i.test(all)) kind = 'plan';
  else if (/^☐|☒|✔ Submit/m.test(text) || options.some(o => /^Type something/i.test(o.label))) kind = 'question';
  else if (/Do you want to (proceed|make this edit|create|allow)|permission|Bash command|Allow /i.test(all)) kind = 'permission';
  const hash = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex').slice(0, 12);
  const id = rows.length ? hash([kind, question, rows]) : hash([kind, question, options.map(o => o.label)]);
  const baseId = rows.length ? hash([kind, question, rows.map(r => r.label)]) : id;
  // the /mcp list without its footer: the keys its footer names ("↑/↓ to navigate · Enter to confirm · Esc to cancel")
  const keys = footer ? footerKeys(footer) : mcpTitle >= 0 ? footerKeys(MCP_FOOTER) : [];
  return { kind, id, baseId, question, text, options, rows, keys, footer };
}

/**
 * 0.16.27: Claude Code's /mcp list (2.1.319-2.1.323): "Manage MCP servers", "18 servers", sections ("User MCPs (…)",
 * "claude.ai", "Built-in MCPs (always available)") with rows "✔ gmail-work   19 tools" and the ❯ cursor, footer
 * "↑/↓ to navigate · Enter to confirm · Esc to cancel". With config warnings above the title ("Server X is defined in
 * multiple scopes…") the list is taller than the window and the footer is cut off: with no footer and no numbered
 * option the screen was "no dialog", the session looked idle in the panel and nothing could be pressed
 * (13.11.2026). The title is enough then. Its server screen ("X MCP Server", 1. View tools / 2. Reconnect / 3. Disable,
 * "Esc to back") has numbered options and a footer - the usual menu.
 */
const MCP_MENU = /^\s*Manage MCP servers\s*$/;
const MCP_FOOTER = '↑/↓ to navigate · Enter to confirm · Esc to cancel';
/** A row of a list drawn with a status sign first (/mcp: ✔ connected, ◯ disabled, ⚠ needs authentication, ✘ failed). */
const STATUS_ROW = /^[✔✓✘✗×◯○●◉⚠△]\s/;
/** "↓ 8 more" / "↑ 3 more" - a paged list's hint, not a row. */
const MORE_ROW = /^[↑↓]\s*\d+\s+more\b/i;

/** Line of the /mcp list's title on screen (only with a ❯ cursor row below it and no input box), or -1. */
function mcpMenuTitle(L: Ln[]): number {
  for (let i = L.length - 1; i >= Math.max(0, L.length - 90); i--) {
    if (!MCP_MENU.test(L[i].plain)) continue;
    return L.slice(i + 1).some(l => CURSOR_ROW.test(l.plain)) ? i : -1;
  }
  return -1;
}

const BG_ROW = /^\s{1,4}(?:❯\s*)?([⏺◯●○◉◎])\s+(\S+)(?:\s{2,}(.*?))?\s*$/;
const BG_TAIL = /\s{2,}((?:\d+h\s*)?(?:\d+m\s*)?\d+s|(?:\d+h\s*)?\d+m)(?:\s*·\s*[↓↑]?\s*([\d.,]+[kKmM]?\s*tokens))?\s*$/;

/** "1h 2m", "10m 4s", "45s" -> seconds */
function durSec(t: string): number | null {
  const m = /^(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?$/.exec(t.trim());
  if (!m || (!m[1] && !m[2] && !m[3])) return null;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}

/**
 * Agents still running in the background (0.15.3): the rows below the input box's bottom rule ("⏺ main" is the main
 * thread and is left out). Only the footer below the last horizontal rule near the bottom is read, so tool lines of
 * the conversation ("⏺ Bash(...)") never count.
 */
export function parseBackground(screen: string): BackgroundTask[] {
  const L = splitLines(screen);
  const from = Math.max(0, L.length - 30);
  let rule = -1;
  for (let i = L.length - 1; i >= from; i--) if (isRule(L[i].plain)) { rule = i; break; }
  if (rule < 0) return [];
  const out: BackgroundTask[] = [];
  let sawMain = false;
  for (let i = rule + 1; i < L.length; i++) {
    const p = L[i].plain;
    const m = BG_ROW.exec(p);
    if (!m) continue;
    if (m[2] === 'main' && !m[3]) { sawMain = true; continue; }
    let rest = m[3] || '';
    // 0.27.4: an agent stopped or finished in the selector stays listed for a while ("stopped · 29s · ↓ 36.9k tokens")
    // until Claude Code clears it; it no longer works in the background
    if (/(?:^|\s)(?:stopped|completed|failed|killed|cancell?ed|done)\s+·/i.test(rest)) continue;
    let elapsed: string | null = null, tokens: string | null = null;
    const t = BG_TAIL.exec('  ' + rest);
    if (t) { elapsed = t[1].replace(/\s+/g, ' ').trim(); tokens = t[2] ? t[2].replace(/\s+/g, ' ') : null; rest = ('  ' + rest).slice(0, t.index).trim(); }
    // a row without "⏺ main" above it and without a time is not the agent list (e.g. a stray bullet)
    if (!sawMain && !elapsed) continue;
    out.push({ kind: 'agent', name: m[2], label: rest.trim(), elapsed, elapsedSec: elapsed ? durSec(elapsed) : null, tokens });
  }
  return [...out, ...footerCounts(L.slice(rule + 1).map(l => l.plain), out.length)];
}

/**
 * 0.23.35: the counter of background work in the footer ("⏵⏵ auto mode on · 1 shell · ← 2 agents · ↓ to manage"): a
 * whole segment of the line. Claude Code counts all its background work there, so agents that already have a row are
 * taken off "N background agents / tasks". Teams, cloud sessions, scheduled tasks and watchers of Artifact comments do
 * not count: they do not work for this session, or wait for good.
 */
const COUNT = /^(\d{1,3}) (?:(shell|monitor|MCP task)s?|background (agent|task|dynamic workflow)s?)$/;
const COUNT_KIND: Record<string, BackgroundTask['kind']> = { shell: 'shell', monitor: 'monitor', 'MCP task': 'task', agent: 'agent', task: 'task', 'dynamic workflow': 'workflow' };
function footerCounts(lines: string[], agents: number): BackgroundTask[] {
  for (const l of lines) {
    for (const seg of l.trim().split(/\s+·\s+/)) {
      const parts = seg.split(', ').map(p => COUNT.exec(p.trim()));
      if (!parts.every(Boolean)) continue;
      return parts.flatMap(m => {
        const n = Number(m![1]) - (m![3] === 'agent' || m![3] === 'task' ? agents : 0);
        const kind = COUNT_KIND[m![2] || m![3]];
        return Array.from({ length: Math.max(0, Math.min(n, 50)) }, () => bareTask(kind));
      });
    }
  }
  return [];
}
export const bareTask = (kind: BackgroundTask['kind']): BackgroundTask => ({ kind, name: kind, label: '', elapsed: null, elapsedSec: null, tokens: null });

export function parseScreen(screen: string): ScreenState {
  const input = parseInput(screen);
  return { input, dialog: input.present ? null : parseDialog(screen), background: parseBackground(screen), diffPanel: diffPanelOpen(screen) };
}

/**
 * 0.16.20: Claude Code's diff panel is open on the right of the screen. It opens by itself in a window at least 144
 * columns wide when the global setting diffSidebarOpen is not set (Longhall windows are 200 wide), takes almost half
 * of the terminal view and shows the repo's uncommitted files: its header "N files changed … source: Current ▾" (or
 * the panel's empty-state lines) stands right of the side column near the top.
 */
const DIFF_HEAD = /(\bfiles? changed\b.*\bsource: \S.*▾|\bsource: \S[^│]*▾\s*$|Nothing here can draw the diff panel|No uncommitted changes)/;
export function diffPanelOpen(screen: string): boolean {
  const plain = screen.trimEnd().split('\n').map(l => stripAnsi(l).trimEnd());
  const col = sidePanelColumn(plain);
  if (col < 0) return false;
  return plain.slice(-60).some(l => l.length > col && DIFF_HEAD.test(l.slice(col + 1)));
}

export const DIALOG_LABEL: Record<string, string> = {
  permission: 'permission dialog', plan: 'plan approval', question: 'question (AskUserQuestion)', trust: 'folder trust prompt', menu: 'selection menu',
  settings: 'settings screen (/permissions)',
};

/**
 * 0.15.8: whether the input box holds the whole pasted text. Claude Code 2.1.31x once showed an empty box for a moment
 * after the paste of a message with an image path and then brought the text back without a 40-character piece from
 * the middle (5.11.2026) - such a box must not get the Enter, and an empty reading alone does not prove a submit.
 * Compared without whitespace (the TUI wraps and indents lines); an image path may show as "[Image #N]", a long paste
 * as "[Pasted text #N +K lines]" (taken as complete).
 */
export function pasteComplete(expected: string, draft: string | null): boolean {
  if (!draft) return false;
  if (/\[Pasted text #\d+/.test(draft)) return true;
  // Unicode: the panel may send decomposed text (NFD, e.g. dictation: "a" + combining ogonek) while the TUI shows it
  // composed - every Polish message was "incomplete" (5.11.2026); compared on base characters, marks and
  // zero-width characters dropped
  const norm = (t: string) => t.normalize('NFKD').replace(/\p{M}/gu, '').replace(/[\s\u200b-\u200d\u2060\ufeff]+/g, '').replace(/\[Image#\d+\]/g, '')
    .replace(/\/(?:Users|home|tmp|private|var)\/[^\s]*?\.(?:png|jpe?g|gif|webp)/gi, '');
  const want = norm(expected);
  return !want || norm(draft).includes(want);
}

/**
 * 0.16.1: Claude's text of the current turn, read from the terminal (plain capture with scrollback). While a permission
 * request or an AskUserQuestion waits, Claude Code has not written the turn's assistant message to the transcript yet,
 * so the panel cannot show the text Claude wrote right before asking (e.g. a mail to approve). This returns the text
 * blocks ("⏺ ...") after the last tool call of the turn, up to the dialog or the input box; null when there are none.
 * A right sidebar ("│" in one column on most lines) is cut off first.
 */
const SUMMARY_VERB = '(?:read|called|ran|searched for|searched|listed|wrote|edited|updated|fetched|created|loaded|used|found)';
// later parts: another verb phrase, or one more tool name of the same verb ("called a, b 2 times")
const SUMMARY_RE = new RegExp(`^  ${SUMMARY_VERB}\\b[^,]*(?:, (?:${SUMMARY_VERB}\\b[^,]*|[\\w.:@/-]+(?: \\d+ times?)?))*$`, 'i');
/**
 * A collapsed tool group of the fullscreen TUI (Claude Code 2.1.318): one indented line such as "Read 3 files, called
 * gmail-work, ran 5 shell commands" or "Called gmail-drafts", capitalized, between blank lines, no "⏺" or "⎿".
 */
export function isToolSummary(lines: string[], i: number): boolean {
  const l = lines[i];
  if (!SUMMARY_RE.test(l) || !/^  [A-Z]/.test(l) || l.length > 220) return false;
  const blank = (j: number) => j < 0 || j >= lines.length || !lines[j].trim();
  return blank(i - 1) && blank(i + 1);
}

/** Footer of a TUI dialog (question, permission, plan approval) at the bottom of the screen. */
export const DIALOG_FOOTER = /Esc to cancel|Enter to (select|confirm)/;

export function turnLead(plain: string, maxChars = 20000): string | null { return turnLeadInfo(plain, maxChars).text; }

/**
 * turnLead plus whether the screen shows where that text starts (0.16.3). In the fullscreen TUI (alternate screen,
 * no tmux scrollback) a long text above a dialog is cut at the top of the screen: then `complete` is false and the
 * agent reads a taller screen (captureExpanded). Complete = the first collected block starts at a "⏺" line with
 * something above it (a tool call, the prompt or an earlier text) - not at the top edge of the capture.
 */
export function turnLeadInfo(plain: string, maxChars = 20000): { text: string | null; complete: boolean } {
  let lines = plain.split('\n').map(l => l.trimEnd());
  // right sidebar: the same column holds "│" on many lines
  const cols = new Map<number, number>();
  let nonEmpty = 0;
  for (const l of lines) { if (!l.trim()) continue; nonEmpty++; const i = l.lastIndexOf('│'); if (i > 20) cols.set(i, (cols.get(i) || 0) + 1); }
  const side = [...cols.entries()].sort((a, b) => b[1] - a[1])[0];
  if (side && nonEmpty && side[1] >= Math.max(5, nonEmpty * 0.3)) lines = lines.map(l => (l.length > side[0] && l[side[0]] === '│' ? l.slice(0, side[0]).trimEnd() : l));
  const isRule = (l: string) => /^\s*─{20,}/.test(l);
  let lastDot = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i].startsWith('⏺')) { lastDot = i; break; }
  if (lastDot < 0) return { text: null, complete: false };
  let firstLine = 0;
  while (firstLine < lines.length && !lines[firstLine].trim()) firstLine++;
  let end = lines.length;
  for (let i = lastDot + 1; i < lines.length; i++) if (isRule(lines[i])) { end = i; break; }
  const isPrompt = (l: string) => /^❯ \S/.test(l) || /^> \S/.test(l);
  // 0.16.5: the user's message comes after the last "⏺" - this turn wrote nothing before the dialog; the text above
  // is the previous turn's answer, not a lead (it was shown above the question as if Claude had just written it)
  for (let i = lastDot + 1; i < end; i++) if (isPrompt(lines[i])) return { text: null, complete: true };
  let start = 0;
  for (let i = lastDot - 1; i >= 0; i--) if (isPrompt(lines[i])) { start = i + 1; break; }
  const TOOL_HEAD = /^⏺ ([\w.:-]+\(|.+ \(MCP\)|.*\(ctrl\+o to expand\)|(Read|Searched|Listed|Wrote|Updated|Ran|Running|Fetched|Called)\b.*…?$)/;
  let collected: string[][] = [];
  let firstAt = -1; // line of the first collected block's "⏺"
  let cur: { tool: boolean; lines: string[]; at: number } | null = null;
  const finish = () => { if (cur && !cur.tool) { const b = [...cur.lines]; while (b.length && !b[b.length - 1].trim()) b.pop(); if (b.some(x => x.trim())) { if (!collected.length) firstAt = cur.at; collected.push(b); } } cur = null; };
  // lines before the first "⏺" in range that are not a tool call: the tail of a text cut at the top edge
  let orphan = false;
  for (let i = start; i < end; i++) {
    const l = lines[i];
    if (l.startsWith('⏺')) {
      finish();
      const tool = TOOL_HEAD.test(l);
      if (tool) { collected = []; orphan = false; }
      cur = { tool, lines: tool ? [] : [l.replace(/^⏺\s?/, '')], at: i };
      continue;
    }
    if (/^\s+⎿/.test(l)) { cur = { tool: true, lines: [], at: i }; collected = []; orphan = false; continue; }
    // 2.1.318 fullscreen: a collapsed tool group is one indented summary line between blank lines
    if (isToolSummary(lines, i)) { finish(); cur = { tool: true, lines: [], at: i }; collected = []; orphan = false; continue; }
    if (!cur && l.trim()) orphan = true;
    if (!l.trim() || /^ {2}/.test(l)) { if (cur && !cur.tool) cur.lines.push(l.replace(/^ {2}/, '')); continue; }
    finish();
  }
  finish();
  const text = collected.map(b => b.join('\n')).join('\n\n').trim();
  if (!text) return { text: null, complete: false };
  const complete = !orphan && firstAt > firstLine;
  return { text: text.length > maxChars ? `${text.slice(0, maxChars)}\n[…]` : text, complete };
}

/**
 * 0.16.20: the better of a lead read from the visible screen now and one read for the same dialog a moment ago (from
 * an enlarged screen). The visible screen of a fullscreen TUI often shows only the tail of a long text, or no "⏺" line
 * at all (null): the earlier, complete read wins whenever it holds what the screen shows now.
 */
export function pickLead(now: string | null, recent: string | null): string | null {
  if (!recent) return now;
  if (!now) return recent;
  const k = (t: string) => t.normalize('NFKD').replace(/\p{M}/gu, '').replace(/\s+/g, '');
  return k(recent).includes(k(now).slice(-200)) || recent.length >= now.length ? recent : now;
}

/**
 * 0.16.21: the terminal view of the panel never shows Claude Code's diff panel. Closing it with /diff (0.16.20) cannot
 * happen while a dialog waits in the session, and a session asking question after question kept it on screen
 * (10.11.2026). A screen with the panel open is cut at the panel's column: every line that has the panel's
 * "│" there loses it and everything right of it.
 */
export function withoutDiffPanel(plain: string): string {
  if (!diffPanelOpen(plain)) return plain;
  const lines = plain.split('\n');
  const col = sidePanelColumn(lines.map(l => stripAnsi(l).trimEnd()));
  if (col < 0) return plain;
  return lines.map(l => (l.length > col && l[col] === '│' ? l.slice(0, col).trimEnd() : l)).join('\n');
}
