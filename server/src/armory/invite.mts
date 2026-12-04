// Team invitations. An invitation is a member record (name, email, role) in the team armory's members.json plus
// generated instructions: how the inviter grants access to the team armory repository, how the new member gets it,
// and how to install Longhall (or only the team plugin without Longhall).
//
// Access providers are adapters. Only the "manual" provider exists: it never changes permissions anywhere and never
// sends anything (no email, no message, no network call) - it only returns text for the inviter to act on. A GitHub
// or CodeCommit provider can be added later by implementing `grant`/`revoke`; until then nothing is automatic.
import { randomBytes } from 'node:crypto';
import type { Member } from '../../../agent/src/armory/model.mjs';
import { marketplaceName } from '../../../agent/src/armory/model.mjs';

export const ROLES = ['member', 'maintainer', 'owner'] as const;
export type RepoHost = 'codecommit' | 'github' | 'gitlab' | 'bitbucket' | 'other' | 'none';

export interface InvitationContext { team: string; member: Member; cloneUrl: string | null; host: RepoHost; inviter: string }
export interface Invitation {
  provider: string;
  automatic: false;
  /** what was sent anywhere: always "nothing" for the manual provider */
  outbound: 'nothing';
  repo: { cloneUrl: string | null; host: RepoHost };
  forInviter: string[];
  forMember: string[];
  withLonghall: string[];
  withoutLonghall: string[];
  text: string;
}

export interface AccessProvider {
  id: string;
  label: string;
  automatic: boolean;
  instructions(ctx: InvitationContext): Invitation;
  /** Automatic providers only (not implemented): grant / revoke repository access. */
  grant?(ctx: InvitationContext): Promise<{ ok: boolean; detail: string }>;
  revoke?(ctx: InvitationContext): Promise<{ ok: boolean; detail: string }>;
}

export function detectHost(url: string | null): RepoHost {
  if (!url) return 'none';
  if (/codecommit/i.test(url)) return 'codecommit';
  if (/github\.com/i.test(url)) return 'github';
  if (/gitlab/i.test(url)) return 'gitlab';
  if (/bitbucket/i.test(url)) return 'bitbucket';
  return 'other';
}

function accessSteps(host: RepoHost, url: string | null, m: Member): string[] {
  const role = m.role === 'member' ? 'read (pull)' : 'read and write (pull, push)';
  switch (host) {
    case 'codecommit': return [
      `Give ${m.name} an AWS IAM identity (user or SSO role) in the account that hosts the repository.`,
      `Attach a policy that allows ${role} on this repository only (codecommit:GitPull${m.role === 'member' ? '' : ', codecommit:GitPush'} on the repository ARN).`,
      `${m.name} needs git credentials for CodeCommit (git-remote-codecommit, HTTPS Git credentials or an SSH key uploaded to their IAM user).`,
    ];
    case 'github': return [`Add ${m.email} as a collaborator (or to the team that owns the repository) with ${role} access.`];
    case 'gitlab': return [`Add ${m.email} to the project with the ${m.role === 'member' ? 'Reporter' : 'Developer'} role (${role}).`];
    case 'bitbucket': return [`Give ${m.email} ${role} access to the repository.`];
    case 'other': return [`Give ${m.name} (${m.email}) ${role} access to ${url} in your git host.`];
    default: return ['The team armory has no git remote yet: add one (git remote add origin <url>), push it, then give the member access to that repository.'];
  }
}

export const MANUAL_PROVIDER: AccessProvider = {
  id: 'manual',
  label: 'Manual (instructions only)',
  automatic: false,
  instructions(ctx) {
    const { team, member: m, cloneUrl, host } = ctx;
    const mk = marketplaceName(team);
    const url = cloneUrl || '<team armory clone URL>';
    const forInviter = [...accessSteps(host, cloneUrl, m), 'Longhall changes no permissions and sends nothing: send the "for the new member" part yourself.'];
    const forMember = [`Clone the team armory: git clone ${url} ~/dev/${team}-armory`, 'Keep it updated with git pull; changes are reviewed like code (pull requests).'];
    const withLonghall = [
      'Install Longhall (agent on each machine, server on one always-on machine): see the Longhall README, "Quick start".',
      `Register the armory in the panel: Armory > Armories > Register (name ${team}, the machine where it is checked out, path ~/dev/${team}-armory).`,
      `Map the team's projects per machine (Armory > Teams > ${team} > Directories, e.g. ~/dev/${team}/**), preview and deploy. The team layer reaches only sessions in those directories.`,
    ];
    const withoutLonghall = [
      `Register the team marketplace once: claude plugin marketplace add ${url}`,
      `In each team project add to .claude/settings.local.json: {"enabledPlugins": {"${team}@${mk}": true}} (local settings stay out of git, so the team layer applies only in that project).`,
      'The team armory must contain the generated marketplace (Armory > Teams > Build marketplace in the inviter\'s panel) for this to work.',
    ];
    const text = [
      `# Invitation to the ${team} team armory`,
      '',
      `Member: ${m.name} <${m.email}>, role: ${m.role}`,
      `Repository: ${url}${host !== 'none' && host !== 'other' ? ` (${host})` : ''}`,
      '',
      '## For the inviter (do this yourself)',
      ...forInviter.map(x => `- ${x}`),
      '',
      '## For the new member',
      ...forMember.map(x => `- ${x}`),
      '',
      '### With Longhall',
      ...withLonghall.map(x => `- ${x}`),
      '',
      '### Without Longhall (Claude Code plugin only)',
      ...withoutLonghall.map(x => `- ${x}`),
      '',
    ].join('\n');
    return { provider: 'manual', automatic: false, outbound: 'nothing', repo: { cloneUrl, host }, forInviter, forMember, withLonghall, withoutLonghall, text };
  },
};

export const PROVIDERS: Record<string, AccessProvider> = { manual: MANUAL_PROVIDER };

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/** Validates and builds a member record (status "invited"). */
export function newMember(body: any, actor: string, existing: Member[]): Member {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const email = typeof body?.email === 'string' ? body.email.trim() : '';
  const role = typeof body?.role === 'string' && (ROLES as readonly string[]).includes(body.role) ? body.role : 'member';
  if (!name || name.length > 120 || /[\n\r<>]/.test(name)) throw Object.assign(new Error('name: 1-120 characters'), { code: 'PARAMS' });
  if (!EMAIL.test(email) || email.length > 200) throw Object.assign(new Error('email: a valid address'), { code: 'PARAMS' });
  if (existing.some(m => m.email.toLowerCase() === email.toLowerCase())) throw Object.assign(new Error(`${email} is already a member of this team`), { code: 'EXISTS' });
  const provider = typeof body?.provider === 'string' ? body.provider : 'manual';
  if (!PROVIDERS[provider]) throw Object.assign(new Error(`provider: only "manual" is available (automatic GitHub / CodeCommit providers are not implemented)`), { code: 'PARAMS' });
  return { id: `m_${randomBytes(6).toString('hex')}`, name, email, role, status: 'invited', addedAt: new Date().toISOString(), addedBy: actor, provider };
}
