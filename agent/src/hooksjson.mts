// Claude Code settings file with the Longhall hooks (passed to managed sessions via --settings).

/**
 * 0.16.9: how long a permission / question / plan request waits for an answer in the panel (24 h; was 540 s) and the
 * Claude Code timeout of the blocking hooks (a little longer, so the agent's own limit ends the wait). Checked on Claude
 * Code 2.1.319: a hook with timeout 1200 s that answered after 660 s was waited for and its answer applied.
 */
export const PERMISSION_WAIT_DEFAULT_SEC = 86_400;
export const BLOCKING_HOOK_TIMEOUT_SEC = PERMISSION_WAIT_DEFAULT_SEC + 120;
/** permissionWaitSec 540 was the default before 0.16.9 and is written in older agent.json files: read as the new default. */
export const OLD_PERMISSION_WAIT_SEC = 540;

export interface HooksJsonOpts { hookTimeoutSec?: number; waitSec?: number; node?: string; /** command prefix, e.g. 'LONGHALL_PREFIX=/x ' or the __LONGHALL_ENV__ placeholder (install.sh) */ env?: string }

export function hooksSettings(home: string, o: HooksJsonOpts = {}): any {
  const node = o.node || '__NODE__';
  const q = (s: string) => (/\s/.test(s) ? `"${s}"` : s);
  const cmd = (event: string, extra = '') => `${o.env || ''}${q(node)} ${q(home + '/hook.mjs')} ${event}${extra}`;
  const wait = o.waitSec ? ` --wait ${o.waitSec}` : '';
  const long = o.hookTimeoutSec ?? BLOCKING_HOOK_TIMEOUT_SEC;
  const quick = (event: string) => [{ hooks: [{ type: 'command', command: cmd(event), timeout: 10 }] }];
  return {
    hooks: {
      SessionStart: quick('SessionStart'),
      UserPromptSubmit: quick('UserPromptSubmit'),
      Stop: quick('Stop'),
      Notification: quick('Notification'),
      SessionEnd: quick('SessionEnd'),
      // All tools; the hook never allows on its own - it waits for a decision from the CLI/panel, without one it fails open to the normal dialog.
      PermissionRequest: [{ matcher: '*', hooks: [{ type: 'command', command: cmd('PermissionRequest', wait), timeout: long }] }],
      Elicitation: [{ hooks: [{ type: 'command', command: cmd('Elicitation', wait), timeout: long }] }],
      // PreToolUse for AskUserQuestion/ExitPlanMode is not needed: both tools go through PermissionRequest
      // (verified on 2.1.310). The agent still handles PreToolUse (agent.json "preToolUseQueue") in case that changes.
    },
    statusLine: { type: 'command', command: cmd('Statusline') },
  };
}
