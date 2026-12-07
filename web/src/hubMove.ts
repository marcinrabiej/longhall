// 0.26.0: Settings > Hub - the pure parts of moving the hub from the panel (what a check answer means, the commands
// shown to the user). The hub runs the installer's `longhall hub move ... --check --json` and later the move itself.

export interface Placement {
  version: string; machine: string | null; host: string; user: string; platform: string;
  movable: boolean; reason: string | null; prefix: string | null; service: string | null;
  importedFrom: { name: string; version: string; at: string } | null;
  log: string[]; started: { target: string; at: string } | null;
}
export interface MovePlan {
  target: string; sshPort?: number; targetOs?: string; targetName?: string; version?: string; versionSource?: 'local' | 'published';
  source?: string; others?: string[]; warnings?: string[]; blockers?: { kind: string; name: string; text: string }[]; key?: string | null;
}
export type CheckAnswer =
  | { ok: true; plan: MovePlan }
  | { ok: false; need: 'host-key'; fingerprints: string[]; error?: string }
  | { ok: false; need: 'key-login'; keyFile?: string; publicKey: string; error?: string }
  | { ok: false; error: string; phase?: string; need?: undefined };

export type CheckView =
  | { kind: 'plan'; plan: MovePlan; blockers: number }
  | { kind: 'host-key'; fingerprints: string[]; host: string }
  | { kind: 'key-login'; publicKey: string; command: string; user: string; host: string }
  | { kind: 'error'; text: string };

/** user@host as the hub reaches the new server (the hub checks the same rule). */
export const validMoveTarget = (v: string): boolean => /^[A-Za-z0-9._][A-Za-z0-9._-]*@[A-Za-z0-9._:\[\]][A-Za-z0-9._:\[\]-]*$/.test(v.trim());
export const splitTarget = (t: string) => { const i = t.lastIndexOf('@'); return { user: t.slice(0, i), host: t.slice(i + 1) }; };

/** The line that authorises the hub's key, to run on the new server (append, never replace). */
export function authorizeCommand(publicKey: string): string {
  const k = publicKey.trim().replace(/'/g, '');
  return `mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${k}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
}

/** What the panel shows for an answer of the check. */
export function checkView(a: CheckAnswer | null | undefined, target: string): CheckView {
  const { user, host } = splitTarget(target);
  if (!a) return { kind: 'error', text: 'No answer from the hub.' };
  if (a.ok) return { kind: 'plan', plan: a.plan, blockers: a.plan.blockers?.length ?? 0 };
  if (a.need === 'host-key' && Array.isArray(a.fingerprints) && a.fingerprints.length) return { kind: 'host-key', fingerprints: a.fingerprints, host };
  if (a.need === 'key-login' && a.publicKey) return { kind: 'key-login', publicKey: a.publicKey, command: authorizeCommand(a.publicKey), user, host };
  return { kind: 'error', text: (a as any).error || 'The check failed.' };
}

/** The command each other computer runs after the move (until the hub re-points them itself). */
export const REHOME_BIN = '"$HOME/.local/share/longhall-managed/bin/longhall"';
export const rehomeCommand = (target: string, sshPort = 22) => `${REHOME_BIN} rehome ${target.trim()}${sshPort && sshPort !== 22 ? ` --ssh-port ${sshPort}` : ''}`;

/** After the page reconnects: did the hub move (the new hub reports the import), or is the old one back? */
export function moveOutcome(before: Placement, after: Placement | null): 'moved' | 'back' | 'unknown' {
  if (!after) return 'unknown';
  if (after.importedFrom && (after.host !== before.host || after.importedFrom.name === before.machine)) return 'moved';
  if (after.host === before.host && after.movable) return 'back';
  return 'unknown';
}
