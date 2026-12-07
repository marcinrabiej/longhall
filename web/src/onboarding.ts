// 0.20.0: first-run setup (#/welcome, components/WelcomePage.tsx). The hub keeps the state (GET/POST /api/onboarding);
// this module has the shapes, the pure rules (tests: web/test/onboarding.test.ts) and a small shared copy of the state
// for the home redirect and the sidebar link. A hub without /api/onboarding (older, 404) = not pending: the panel
// behaves as before.

export type StepId = 'engines' | 'folders' | 'phone' | 'machines' | 'session';
export const STEPS: StepId[] = ['engines', 'folders', 'phone', 'machines', 'session'];

export interface Onboarding {
  pending: boolean; startedAt: string | null; finishedAt: string | null;
  steps: Record<StepId, boolean>;
  hub: { version: string; machine: string | null; user: string; host: string; port: number; publicUrl: string };
  join: { installUrl: string; command: string };
}

export type EngineState = 'ready' | 'sign-in' | 'missing' | 'disabled' | 'unknown';
export interface EngineStatus {
  id: 'claude' | 'codex' | 'antigravity'; label: string;
  installed: boolean; enabled: boolean; version: string | null; binary: string | null;
  signedIn: boolean | null; account: string | null; detail: string | null;
  state: EngineState;
  install: { commands: string[]; url: string };
  signIn: { commands: string[]; note: string | null };
}
export interface EnginesView { machine: string; platform: string; checkedAt: string; engines: EngineStatus[] }

/** The badge of one engine card: its text and tone (a class suffix). */
export function engineBadge(e: Pick<EngineStatus, 'state' | 'account'>): { text: string; tone: 'ok' | 'warn' | 'bad' | 'off' } {
  switch (e.state) {
    case 'ready': return { text: e.account ? `Ready · ${e.account}` : 'Ready', tone: 'ok' };
    case 'sign-in': return { text: 'Sign in needed', tone: 'warn' };
    case 'missing': return { text: 'Not installed', tone: 'bad' };
    case 'disabled': return { text: 'Turned off', tone: 'off' };
    default: return { text: 'Could not check', tone: 'warn' };
  }
}

/** Done steps out of all five, and the line shown at the top. */
export function progress(steps: Partial<Record<StepId, boolean>> | null | undefined): { done: number; total: number; text: string } {
  const done = STEPS.filter(s => steps?.[s]).length;
  return { done, total: STEPS.length, text: `${done} of ${STEPS.length} done` };
}

/** A user@host the other computer can reach the hub at: no spaces or shell characters. */
export const validTarget = (v: string): boolean => /^[A-Za-z0-9._-]+@[A-Za-z0-9._:\[\]-]+$/.test(v.trim());

/**
 * The join command with the hub address the user typed: every `<hub.user>@<hub.host>` in it is replaced; a command
 * without that literal gets its first user@host word replaced instead. An invalid address leaves the command as is.
 */
export function joinCommand(command: string, hub: { user: string; host: string }, target: string): string {
  const t = target.trim();
  if (!validTarget(t)) return command;
  const def = `${hub.user}@${hub.host}`;
  if (command.includes(def)) return command.split(def).join(t);
  return command.replace(/(^|[\s'"])[A-Za-z0-9._-]+@[A-Za-z0-9._:\[\]-]+(?=$|[\s'"])/, (_m, pre) => pre + t);
}

/** 0.21.0: the command that moves the hub to another computer, and where to run it. */
export const MOVE_HUB_COMMAND = 'longhall hub move user@server';
export const moveHubWhere = (hubMachine: string | null | undefined): string =>
  hubMachine ? `Run this in a terminal on ${hubMachine}, where the hub runs now:` : 'Run this in a terminal on the computer where the hub runs now:';

/** The home route sends to #/welcome once per page load while the hub says setup is pending. */
export function shouldRedirect(routeName: string, ob: Pick<Onboarding, 'pending'> | null, alreadyRedirected: boolean): boolean {
  return routeName === 'home' && !!ob?.pending && !alreadyRedirected;
}

/** Engines that are ready on any machine (step 1 needs one; with none the page warns but does not block). */
export const readyCount = (views: (EnginesView | null | undefined)[]): number => views.reduce((n, v) => n + (v?.engines.filter(e => e.state === 'ready').length || 0), 0);

// ---------- shared state (the redirect in App, the sidebar link, the page) ----------

let current: Onboarding | null = null;
let loaded = false;
const subs = new Set<() => void>();
export const getOnboarding = () => current;
export const onboardingLoaded = () => loaded;
export function setOnboarding(o: Onboarding | null) { current = o; loaded = true; subs.forEach(f => f()); }
export function subscribeOnboarding(f: () => void): () => void { subs.add(f); return () => { subs.delete(f); }; }
