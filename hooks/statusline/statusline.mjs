#!/usr/bin/env node
// Longhall statusline: shows model, effort, context and plan limits,
// and appends every change of the limit percentage to ~/.local/state/longhall/rate-limits.jsonl
// (data for calibrating limit units and the plan-limit readings). Every `rate_limits` window with `used_percentage`
// is logged generically under `limits` (0.13.0); the five_hour_* / seven_day_* fields stay for older readers.
// Never throws - the status line must always show something.
import { readFileSync, appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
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
    let last = '';
    try { last = readFileSync(lastFile, 'utf8'); } catch {}
    if (key !== last) {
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
      writeFileSync(lastFile, key);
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
