#!/usr/bin/env node
// Longhall statusline: shows model, effort, context and plan limits,
// and appends every change of a session's limit percentages to ~/.local/state/longhall/rate-limits.jsonl
// (data for calibrating limit units and the plan-limit readings). Every `rate_limits` window with `used_percentage`
// is logged generically under `limits` (0.13.0); the five_hour_* / seven_day_* fields stay for older readers.
// Never throws - the status line must always show something.
import { readFileSync, appendFileSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';

let input = '';
try { input = readFileSync(0, 'utf8'); } catch {}
let d = {};
try { d = JSON.parse(input || '{}'); } catch {}

const rl = d.rate_limits || {};
const five = rl.five_hour || null;
const week = rl.seven_day || null;
const pct = (w) => (w && typeof w.used_percentage === 'number') ? w.used_percentage : null;
// every window Claude Code reports (five_hour, seven_day, spend_limit behind a gateway, future scoped ones)
const windows = {};
for (const k of Object.keys(rl).sort()) {
  const w = rl[k];
  if (w && typeof w === 'object' && typeof w.used_percentage === 'number') windows[k] = { used_percentage: w.used_percentage, resets_at: w.resets_at ?? null };
}

try {
  const p5 = pct(five), p7 = pct(week);
  if (Object.keys(windows).length) {
    // state dir as in the agent: LONGHALL_STATE_DIR, isolated install LONGHALL_PREFIX/state, default ~/.local/state/longhall
    const dir = process.env.LONGHALL_STATE_DIR || (process.env.LONGHALL_PREFIX ? join(process.env.LONGHALL_PREFIX, 'state') : join(homedir(), '.local', 'state', 'longhall'));
    mkdirSync(dir, { recursive: true });
    // 0.24.0: the account profile of the session (Longhall sets CLAUDE_CONFIG_DIR=<...>/profiles/<id>/claude for it)
    const profile = /\/profiles\/([a-z0-9][a-z0-9-]{0,31})\/claude\/?$/.exec(process.env.CLAUDE_CONFIG_DIR || '')?.[1] || null;
    const lastFile = join(dir, profile ? `rate-limits.${profile}.last` : 'rate-limits.last');
    const key = JSON.stringify(windows);
    // 0.27.3: a line only when the windows of THIS session change. Claude Code keeps showing the values of a session's
    // last request, so an idle session repeated its stale 19% about every hour; with one machine-wide "last" it was
    // logged each time another session had logged 77% in between, and the hub read it as a reset in the middle of the
    // week (the owner's 80% shown as 19-37% for minutes). The file keeps the last windows of recent sessions.
    let state = { sessions: {} };
    try { const v = JSON.parse(readFileSync(lastFile, 'utf8')); if (v && typeof v === 'object' && v.sessions && typeof v.sessions === 'object') state = v; } catch {}
    const sid = typeof d.session_id === 'string' && d.session_id ? d.session_id : '-';
    const prev = state.sessions[sid];
    if (!prev || prev.k !== key) {
      const rec = {
        ts: new Date().toISOString(),
        host: hostname(),
        session_id: d.session_id ?? null,
        model: d.model?.id ?? null,
        effort: d.effort?.level ?? null,
        five_hour_pct: p5,
        five_hour_resets_at: five?.resets_at ?? null,
        seven_day_pct: p7,
        seven_day_resets_at: week?.resets_at ?? null,
        limits: windows,
        session_cost_usd: d.cost?.total_cost_usd ?? null,
        ...(profile ? { profile } : {}),
      };
      appendFileSync(join(dir, 'rate-limits.jsonl'), JSON.stringify(rec) + '\n');
      state.sessions[sid] = { k: key, t: rec.ts };
      const keep = Object.entries(state.sessions).sort((a, b) => String(b[1]?.t).localeCompare(String(a[1]?.t))).slice(0, 100);
      // several sessions write it: a whole file or the previous one, never half of it
      const tmp = `${lastFile}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ sessions: Object.fromEntries(keep) }));
      renameSync(tmp, lastFile);
    }
  }
} catch {}

const parts = [];
if (d.model?.display_name) parts.push(d.model.display_name);
if (d.effort?.level) parts.push(d.effort.level);
const ctx = d.context_window?.used_percentage;
if (typeof ctx === 'number') parts.push(`context ${Math.round(ctx)}%`);
const fmt = (v) => `${Math.round(v)}%`;
if (pct(five) !== null) parts.push(`5h ${fmt(pct(five))}`);
if (pct(week) !== null) parts.push(`week ${fmt(pct(week))}`);
process.stdout.write(parts.join(' · '));
