import { Lock, UserRound } from 'lucide-react';
import type { SessionState, SessionTool } from '../types';
import { TOOL_BADGE, TOOL_TITLE } from '../codex';
import { profileName, useProfiles } from '../profiles';
import { STATE_LABEL } from '../util';

export function StateDot({ state, title }: { state: SessionState; title?: string }) {
  return <span className={`st ${state}`} title={title || STATE_LABEL[state]} aria-label={STATE_LABEL[state]} />;
}

/**
 * 0.23.32: the dot of a session in a list says one thing: filled green = finished and not opened since. Otherwise it is
 * an empty ring, pulsing while the session works; a request waiting for the user has its own "!" mark in the row.
 */
export function SeenDot({ state, unseen, bg }: { state: SessionState; unseen?: boolean; bg?: boolean }) {
  const label = unseen ? 'finished, not opened yet' : STATE_LABEL[state];
  return <span className={`st ring ${state}${bg && state !== 'ended' ? ' bg' : ''}${unseen ? ' unseen' : ''}`} title={label} aria-label={label} data-testid="seen-dot" data-unseen={unseen ? '1' : undefined} />;
}

export function StateBadge({ state, approx }: { state: SessionState; approx?: boolean }) {
  return <span className={`badge ${state}`} title={approx ? 'state from the Claude Code registry (session without Longhall hooks)' : undefined}><span className={`st ${state}`} />{STATE_LABEL[state]}{approx ? ' ?' : ''}</span>;
}

export function LockIcon({ size = 12, title }: { size?: number; title?: string }) {
  return <span className="lock" title={title || 'Unmanaged session (your terminal session) - writing requires confirmation'}><Lock size={size} /></span>;
}

/** Which coding agent runs the session: claude, codex or gemini (Antigravity); on every session since 0.15.2. */
export function ToolBadge({ tool }: { tool: SessionTool }) {
  return <span className={`tool-badge ${tool}`} data-testid="tool-badge" data-tool-badge={tool} title={TOOL_TITLE[tool]}>{TOOL_BADGE[tool]}</span>;
}

/** 0.24.0: the account profile of a session, when it is not the machine's own logins. */
export function ProfileBadge({ machine, profile }: { machine: string; profile?: string | null }) {
  useProfiles();
  if (!profile || profile === 'default') return null;
  const name = profileName(machine, profile);
  return <span className="profile-badge" data-testid="profile-badge" title={`Runs on the accounts of the profile ${name}`}><UserRound size={10} />{name}</span>;
}
