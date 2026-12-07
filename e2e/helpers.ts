// Shared E2E helpers: screenshots, API calls, polling, and the protected-session safety check.
import { test, expect, type Page, type APIRequestContext } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { E2E, hub, local } from './env';

export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Screenshot into LONGHALL_E2E_SHOTS_DIR as <name>.png. */
export async function shot(page: Page, name: string, fullPage = false) {
  mkdirSync(E2E.shotsDir, { recursive: true });
  await page.screenshot({ path: join(E2E.shotsDir, `${name}.png`), fullPage });
}
export const shotPath = (name: string) => { mkdirSync(E2E.shotsDir, { recursive: true }); return join(E2E.shotsDir, `${name}.png`); };

export async function apiGet(rq: APIRequestContext, path: string) {
  const r = await rq.get(path);
  expect(r.ok(), `${path}: ${r.status()}`).toBeTruthy();
  return r.json();
}
export async function apiPost(rq: APIRequestContext, path: string, data: any) {
  const r = await rq.post(path, { data });
  const j = await r.json();
  expect(r.ok(), `${path}: ${JSON.stringify(j)}`).toBeTruthy();
  return j;
}
export async function until(pred: () => Promise<boolean>, ms: number, what: string) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await pred().catch(() => false)) return; await sleep(1500); }
  throw new Error(`${what}: not reached within ${Math.round(ms / 1000)} s`);
}

export const sessPath = (machine: string, sid: string, rest = '') => `/api/machines/${encodeURIComponent(machine)}/sessions/${encodeURIComponent(sid)}${rest}`;
export const sessHref = (machine: string, sid: string) => `/#/s/${encodeURIComponent(machine)}/${encodeURIComponent(sid)}`;

/** Throws when a name matches a protected tmux session (call before creating or killing a session by name). */
export function assertNotProtected(name: string) {
  if (E2E.protectedSessions.includes(name)) throw new Error(`refusing to touch protected session "${name}"`);
}

/** True when a tree session belongs to a protected tmux session (by tmux name or display name). */
export function isProtected(s: { name?: string | null; tmux?: { session: string } | null }): boolean {
  return E2E.protectedSessions.some(p => p === s.tmux?.session || p === s.name);
}

type Snap = Map<string, string>; // tmux session name -> created timestamp
function tmuxSnapshot(run: (cmd: string) => string, where: string): Snap | null {
  try {
    const out = run(`tmux ls -F '#{session_name}\t#{session_created}' 2>/dev/null || true`);
    return new Map(out.split('\n').filter(Boolean).map(l => { const [n, c] = l.split('\t'); return [n, c || ''] as [string, string]; }));
  } catch (e: any) {
    console.warn(`[safety] tmux ls on ${where} failed: ${String(e.message || e).split('\n')[0]}`);
    return null;
  }
}

/**
 * Snapshots tmux sessions on the hub (and locally, when the hub is remote) before the spec and asserts that every
 * protected session that existed at the start still exists, with the same creation time, at the end.
 * Call once at the top level of each spec file.
 */
export function guardProtectedSessions() {
  const targets: { where: string; run: (cmd: string) => string }[] = [{ where: 'local', run: local }];
  if (E2E.hubSsh.length) targets.push({ where: 'hub', run: hub });
  const before = new Map<string, Snap | null>();
  test.beforeAll(() => {
    if (!E2E.protectedSessions.length) return;
    for (const t of targets) before.set(t.where, tmuxSnapshot(t.run, t.where));
  });
  test.afterAll(() => {
    if (!E2E.protectedSessions.length) return;
    for (const t of targets) {
      const b = before.get(t.where);
      if (!b) continue;
      const a = tmuxSnapshot(t.run, t.where);
      expect(a, `[safety] tmux ls on ${t.where} at the end`).not.toBeNull();
      for (const p of E2E.protectedSessions) {
        if (!b.has(p)) continue;
        expect(a!.has(p), `[safety] protected session "${p}" on ${t.where} disappeared`).toBe(true);
        expect(a!.get(p), `[safety] protected session "${p}" on ${t.where} was recreated`).toBe(b.get(p));
      }
    }
  });
}
