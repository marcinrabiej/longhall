// 0.28.5: which Claude Code sessions ran on an account profile (profiles.mts). A profile's transcripts live in the shared
// ~/.claude/projects (its claude/projects is a link), so the usage collector cannot tell them apart by directory: the
// agent hands it a sessionId -> profile map and the collector tags those records with `profile`. The hub then keeps them
// out of the machine owner's numbers and calibrates them against that profile account's own weekly limit reading.
//
// Sources, in order of precedence:
// - this index (<stateDir>/profile-sessions.json): every profile session the agent has listed, kept for 120 days
//   (the longest usage report), so a session survives its process, its recipe moving on /clear and an agent restart
// - recipes of managed sessions (recipe.profile)
// - the status line log (rate-limits.jsonl): every line of a profile session carries session_id and profile
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PROFILE_ID, DEFAULT_PROFILE } from './profiles.mjs';

const KEEP_MS = 120 * 86400e3;
const isProfile = (p: unknown): p is string => typeof p === 'string' && p !== DEFAULT_PROFILE && PROFILE_ID.test(p);

/** Persistent sessionId -> profile index; `note` writes the file only when a new session (or another profile) shows up. */
export class ProfileSessionIndex {
  private map: Map<string, { profile: string; seenAt: number }> | null = null;
  constructor(private file: string) {}

  private load() {
    if (this.map) return this.map;
    this.map = new Map();
    try {
      const j = JSON.parse(readFileSync(this.file, 'utf8'));
      const now = Date.now();
      for (const [sid, v] of Object.entries<any>(j?.sessions || {})) if (isProfile(v?.profile) && typeof v.seenAt === 'number' && now - v.seenAt < KEEP_MS) this.map.set(sid, { profile: v.profile, seenAt: v.seenAt });
    } catch { /* no index yet */ }
    return this.map;
  }

  /** Records the profile sessions of a session list (default-profile sessions are skipped). */
  note(sessions: Iterable<{ sessionId?: string | null; profile?: string | null }>, nowMs = Date.now()) {
    const m = this.load();
    let changed = false;
    for (const s of sessions) {
      if (!s?.sessionId || !isProfile(s.profile)) continue;
      const cur = m.get(s.sessionId);
      // seenAt moves once a day at most: no write on every list
      if (!cur || cur.profile !== s.profile || nowMs - cur.seenAt > 86400e3) { m.set(s.sessionId, { profile: s.profile, seenAt: nowMs }); changed = true; }
    }
    if (!changed) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ sessions: Object.fromEntries(m) }));
      renameSync(tmp, this.file);
    } catch { /* best effort: the other sources still apply */ }
  }

  entries(): Record<string, string> {
    return Object.fromEntries([...this.load()].map(([sid, v]) => [sid, v.profile]));
  }
}

/** sessionId -> profile from status line log lines (rate-limits.jsonl text). */
export function profileSessionsFromRateLog(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of text.split('\n')) {
    if (!l.includes('"profile"')) continue;
    try { const x = JSON.parse(l); if (isProfile(x.profile) && typeof x.session_id === 'string' && x.session_id) out[x.session_id] = x.profile; } catch { /* torn line */ }
  }
  return out;
}

/** The merged map: the index wins over recipes, recipes over the status line log. */
export function profileSessionMap(index: Record<string, string>, recipes: Iterable<{ sessionId?: string | null; profile?: string | null }>, rateLog: string): Record<string, string> {
  const out: Record<string, string> = { ...profileSessionsFromRateLog(rateLog) };
  for (const r of recipes) if (r?.sessionId && isProfile(r.profile)) out[r.sessionId] = r.profile;
  Object.assign(out, index);
  return out;
}

/**
 * Projects roots of profiles that are NOT the shared one (a profile whose claude/projects is its own directory instead of
 * the link to ~/.claude/projects): the collector scans each of them separately with --root and --profile.
 */
export function ownProfileRoots(profiles: { id: string; claudeDir: string | null }[], sharedRoot: string): { profile: string; root: string }[] {
  const real = (p: string) => { try { return realpathSync(p); } catch { return null; } };
  const shared = real(sharedRoot);
  const out: { profile: string; root: string }[] = [];
  for (const p of profiles) {
    if (!p.claudeDir || !isProfile(p.id)) continue;
    const root = join(p.claudeDir, 'projects');
    if (!existsSync(root)) continue;
    const r = real(root);
    if (r && r !== shared) out.push({ profile: p.id, root });
  }
  return out;
}
