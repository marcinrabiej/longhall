// 0.27.4: stopping background work through Claude Code's task list and agent selector, against a scripted TUI whose
// views copy Claude Code 2.1.334 (captured on hidden test sessions with synthetic tasks: sleep / http.server).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stopBackground, bgView, BgTty } from '../bgstop.mjs';
import { parseBackground } from '../screen.mjs';

const RULE = '─'.repeat(120);
type Agent = { name: string; label: string; stopped: boolean };

class FakeTui implements BgTty {
  view: 'input' | 'footer' | 'list' | 'detail' | 'selector' | 'dialog' = 'input';
  cur = 0;
  draft = '';
  submitted: string[] = [];
  keyLog: string[] = [];
  /** list rows whose `x` is ignored (an agent row in the task list) */
  constructor(public shells: string[], public agents: Agent[], opts: { draft?: string; dialog?: boolean } = {}) {
    if (opts.draft) this.draft = opts.draft;
    if (opts.dialog) this.view = 'dialog';
  }
  running() { return this.agents.filter(a => !a.stopped); }
  listItems() { return [...this.shells.map(n => ({ n, agent: false })), ...this.running().map(a => ({ n: a.label, agent: true }))]; }
  footer(focus: boolean) {
    const s = this.shells.length, a = this.running().length;
    const count = s && a ? `${s + a} background tasks · ` : s ? `${s} shell${s > 1 ? 's' : ''} · ` : '';
    const tail = focus ? 'enter to view tasks' : (s || a ? '↓ to manage' : '');
    return `  ⏵⏵ auto mode on${count || tail ? ' · ' : ''}${count}${tail}`.replace(/ · $/, '');
  }
  agentRows(selector: boolean) {
    if (!this.agents.length) return [];
    const rows = [`${selector && this.cur === 0 ? '❯' : ' '} ⏺ main`];
    this.agents.forEach((a, i) => rows.push(`${selector && this.cur === i + 1 ? '❯' : ' '} ◯ general-purpose  ${a.label}${' '.repeat(40)}${a.stopped ? 'stopped · ' : ''}21s · ↓ 40.4k tokens`));
    return rows;
  }
  screen(esc: boolean) {
    const head = ['⏺ ok', '✻ Waiting for 1 background agent to finish', RULE];
    const input = this.draft || (esc ? '\x1b[2mcheck the result\x1b[0m' : 'check the result');
    const box = [`❯ ${input}`, RULE, '  Haiku 5.5 · medium · context 6%'];
    if (this.view === 'dialog') return [...head, ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' Esc to cancel'].join('\n');
    if (this.view === 'input') return [...head, ...box, this.footer(false), ...this.agentRows(false)].join('\n');
    if (this.view === 'footer') return [...head, ...box, this.footer(true), ...this.agentRows(false)].join('\n');
    if (this.view === 'selector') {
      const a = this.cur > 0 ? this.agents[this.cur - 1] : null;
      return [...head, ...box, a ? `  enter to view · x to ${a.stopped ? 'clear' : 'stop'}` : '  ↑/↓ to select', ...this.agentRows(true)].join('\n');
    }
    if (this.view === 'detail') {
      return [...head, '  Run a background command', '  shell', '  Status:   running', '  Runtime:  57s', `  Command:  ${this.shells[0]}`, '  Output', '  No output yet', '  ← to go back · x to stop · Enter/Space to close · Esc to close'].join('\n');
    }
    const items = this.listItems();
    const rows = ['  Background', `  ${items.length} background task${items.length === 1 ? '' : 's'}`];
    if (this.shells.length) { rows.push('    Shells'); this.shells.forEach((n, i) => rows.push(`  ${this.cur === i ? '❯' : ' '} ⏺ ${n}   running`)); }
    if (this.running().length) { rows.push('    Background agents'); this.running().forEach((a, i) => rows.push(`  ${this.cur === this.shells.length + i ? '❯' : ' '} ⏺ ${a.label}   running · Haiku 5.5`)); }
    rows.push('      Earlier in this session (1)', '  ↑/↓ to navigate · x to stop · Enter to view · Esc to close');
    return [...head, ...rows].join('\n');
  }
  async capture() { return this.screen(false); }
  async captureEsc() { return this.screen(true); }
  async keys(...ks: string[]) {
    for (const k of ks) {
      this.keyLog.push(k);
      switch (this.view) {
        case 'input':
          if (k === 'Down' && !this.draft) { if (this.shells.length) this.view = 'footer'; else if (this.agents.length) { this.view = 'selector'; this.cur = 0; } }
          else if (k === 'Enter') { this.submitted.push(this.draft); this.draft = ''; }
          else if (k.length === 1) this.draft += k;
          break;
        case 'footer':
          if (k === 'Enter') { const it = this.listItems(); if (it.length === 1 && !it[0].agent) this.view = 'detail'; else { this.view = 'list'; this.cur = 0; } }
          if (k === 'Escape' || k === 'Up') this.view = 'input';
          break;
        case 'detail':
          if (k === 'x') { this.shells.shift(); this.view = 'input'; }
          if (k === 'Escape') this.view = 'input';
          break;
        case 'list': {
          const it = this.listItems();
          if (k === 'Down') this.cur = Math.min(this.cur + 1, it.length - 1);
          if (k === 'Up') this.cur = Math.max(0, this.cur - 1);
          if (k === 'Escape') this.view = 'input';
          if (k === 'x' && it[this.cur] && !it[this.cur].agent) { this.shells.splice(this.cur, 1); this.cur = Math.min(this.cur, Math.max(0, this.listItems().length - 1)); if (!this.listItems().length) this.view = 'input'; }
          break;
        }
        case 'selector':
          if (k === 'Down') this.cur = Math.min(this.cur + 1, this.agents.length);
          if (k === 'Up') this.cur = Math.max(0, this.cur - 1);
          if (k === 'Escape') this.view = 'input';
          if (k === 'x' && this.cur > 0) { const a = this.agents[this.cur - 1]; if (!a.stopped) a.stopped = true; else { this.agents.splice(this.cur - 1, 1); this.cur = Math.min(this.cur, this.agents.length); } }
          break;
        case 'dialog':
          break;
      }
    }
  }
}

function env() { let t = 1_000_000; return { now: () => t, sleep: async (ms: number) => { t += ms; } }; }

test('bgstop: two shells and an agent - shells in the task list, the agent in the agent selector; nothing typed or submitted', async () => {
  const tui = new FakeTui(['python3 -m http.server 8797', 'python3 -m http.server 8796'], [{ name: 'general-purpose', label: 'server three', stopped: false }]);
  const r = await stopBackground(tui, env());
  assert.equal(r.error, null);
  assert.deepEqual(r.stopped.map(s => [s.kind, s.name]), [['task', 'python3 -m http.server 8797'], ['task', 'python3 -m http.server 8796'], ['agent', 'general-purpose server three']]);
  assert.deepEqual(tui.shells, []);
  assert.ok(tui.agents.every(a => a.stopped));
  assert.deepEqual(tui.submitted, []);
  assert.equal(tui.draft, '');
  assert.equal(tui.view, 'input');
  assert.deepEqual(r.remaining, []);
});

test('bgstop: a single shell opens its detail view at once and is stopped there', async () => {
  const tui = new FakeTui(['sleep 900'], []);
  const r = await stopBackground(tui, env());
  assert.equal(r.error, null);
  assert.deepEqual(r.stopped, [{ kind: 'task', name: 'sleep 900' }]);
  assert.deepEqual(tui.keyLog, ['Down', 'Enter', 'x']);
});

test('bgstop: only agents - Down opens the agent selector; each agent is stopped, the cleared view returns to the input', async () => {
  const tui = new FakeTui([], [{ name: 'general-purpose', label: 'disk search', stopped: false }, { name: 'general-purpose', label: 'ranking', stopped: false }]);
  const r = await stopBackground(tui, env());
  assert.equal(r.error, null);
  assert.deepEqual(r.stopped.map(s => s.name), ['general-purpose disk search', 'general-purpose ranking']);
  assert.ok(!tui.keyLog.includes('Enter'));
  assert.deepEqual(tui.submitted, []);
  assert.equal(tui.view, 'input');
});

test('bgstop: text in the input box or an open dialog - no key at all', async () => {
  const a = new FakeTui(['sleep 900'], [], { draft: 'half-written message' });
  const ra = await stopBackground(a, env());
  assert.match(ra.error!, /input box holds text/);
  assert.deepEqual(a.keyLog, []);
  const b = new FakeTui(['sleep 900'], [], { dialog: true });
  const rb = await stopBackground(b, env());
  assert.match(rb.error!, /unknown view or a dialog/);
  assert.deepEqual(b.keyLog, []);
});

test('bgstop: nothing in the background - no key', async () => {
  const tui = new FakeTui([], []);
  const r = await stopBackground(tui, env());
  assert.equal(r.error, null);
  assert.deepEqual(r.stopped, []);
  assert.deepEqual(tui.keyLog, []);
});

test('bgView and parseBackground: an agent row marked "stopped" is no background work any more', () => {
  const tui = new FakeTui([], [{ name: 'general-purpose', label: 'local server', stopped: true }]);
  const plain = tui.screen(false);
  assert.deepEqual(parseBackground(plain), []);
  const v = bgView(plain, tui.screen(true));
  assert.equal(v.kind, 'input');
  const live = new FakeTui([], [{ name: 'general-purpose', label: 'local server', stopped: false }]).screen(false);
  assert.deepEqual(parseBackground(live).map(b => [b.kind, b.label]), [['agent', 'local server']]);
});
