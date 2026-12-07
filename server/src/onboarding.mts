// 0.20.0: onboarding of a new hub (the panel's setup page). kv `onboarding` = { pending, startedAt, finishedAt, steps }.
// The installer starts it after a fresh hub install (POST /api/onboarding/start, admin token only); the user marks
// steps, finishes or reopens it in the web panel (POST /api/onboarding). A hub without the row (every installation
// from before 0.20.0) answers pending: false - an existing hub is never sent to the setup page by itself.
import { hostname, userInfo } from 'node:os';
import { HttpError } from './hub.mjs';
import type { Db } from './db.mjs';
import type { ServerConfig } from './config.mjs';

export const ONBOARDING_KEY = 'onboarding';
export const ONBOARDING_STEPS = ['engines', 'folders', 'phone', 'machines', 'session'] as const;
export type OnboardingStep = typeof ONBOARDING_STEPS[number];
export const DEFAULT_INSTALL_URL = 'https://longhall.ai/install.sh';

export interface OnboardingRow { pending: boolean; startedAt: string | null; finishedAt: string | null; steps: Record<OnboardingStep, boolean> }
export interface OnboardingView extends OnboardingRow {
  hub: { version: string; machine: string | null; user: string; host: string; port: number; publicUrl: string };
  join: { installUrl: string; command: string };
}

const iso = (v: any) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null);

/** The stored row with defaults (no row = never started: pending false, no step done). */
export function onboardingOf(v: any): OnboardingRow {
  const steps = Object.fromEntries(ONBOARDING_STEPS.map(s => [s, v?.steps?.[s] === true])) as Record<OnboardingStep, boolean>;
  return { pending: v?.pending === true, startedAt: iso(v?.startedAt), finishedAt: iso(v?.finishedAt), steps };
}

/** A change from the web panel: {step, done} | {finish: true} | {reopen: true}; throws 400 on anything else. */
export function applyOnboarding(prev: OnboardingRow, body: any, now: string): OnboardingRow {
  const b = body && typeof body === 'object' ? body : {};
  if (b.step !== undefined) {
    if (!ONBOARDING_STEPS.includes(b.step)) throw new HttpError(400, 'PARAMS', `step: one of ${ONBOARDING_STEPS.join(', ')}`);
    if (typeof b.done !== 'boolean') throw new HttpError(400, 'PARAMS', 'done: true or false');
    return { ...prev, steps: { ...prev.steps, [b.step]: b.done } };
  }
  if (b.finish === true) return { ...prev, pending: false, finishedAt: now };
  if (b.reopen === true) return { ...prev, pending: true, startedAt: prev.startedAt || now, finishedAt: null };
  throw new HttpError(400, 'PARAMS', 'one of {step, done}, {finish: true}, {reopen: true}');
}

/** The installer's start: only a hub that never started onboarding (never reopens a finished one). */
export function startOnboarding(prev: OnboardingRow, now: string): OnboardingRow | null {
  if (prev.pending || prev.startedAt || prev.finishedAt) return null;
  return { ...prev, pending: true, startedAt: now, finishedAt: null };
}

/** The hub's own agent: the first machine of type local from server.json (panel-added machines never count). */
export function hubMachine(cfg: ServerConfig): string | null {
  return (cfg.machines || []).find(m => m.type === 'local')?.name ?? null;
}

export function joinCommand(installUrl: string, user: string, host: string): string {
  return `curl -fsSL ${installUrl} | bash -s -- join --hub ${user}@${host}`;
}

export class OnboardingService {
  constructor(private db: Db, private cfg: ServerConfig, private version: string, private os = { user: () => { try { return userInfo().username; } catch { return process.env.USER || 'user'; } }, host: () => hostname() }) {}

  row(): OnboardingRow { return onboardingOf(this.db.kvGet(ONBOARDING_KEY)); }

  view(): OnboardingView {
    const user = this.os.user(), host = this.os.host();
    const installUrl = this.cfg.installUrl || DEFAULT_INSTALL_URL;
    return {
      ...this.row(),
      hub: { version: this.version, machine: hubMachine(this.cfg), user, host, port: this.cfg.port, publicUrl: this.cfg.publicUrl },
      join: { installUrl, command: joinCommand(installUrl, user, host) },
    };
  }

  update(body: any, actor: string): OnboardingView {
    const prev = this.row();
    const next = applyOnboarding(prev, body, new Date().toISOString());
    this.db.kvSet(ONBOARDING_KEY, next);
    this.db.audit({ actor, method: 'onboarding.update', params: { change: body?.step !== undefined ? { step: body.step, done: body.done } : body?.finish ? 'finish' : 'reopen', pending: next.pending }, ok: true });
    return this.view();
  }

  start(actor: string): OnboardingView {
    const next = startOnboarding(this.row(), new Date().toISOString());
    if (next) {
      this.db.kvSet(ONBOARDING_KEY, next);
      this.db.audit({ actor, method: 'onboarding.start', params: { startedAt: next.startedAt }, ok: true });
    }
    return this.view();
  }
}
