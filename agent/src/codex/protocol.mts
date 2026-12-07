// The subset of the Codex app-server protocol (JSON-RPC 2.0 over stdio, one JSON message per line) that Longhall
// relies on, pinned against codex-cli 0.166.0-alpha.5.1. Generated from the installed binary with
// `codex app-server generate-ts --out <dir>` / `generate-json-schema --out <dir>`; `npm run codex-protocol` (agent)
// regenerates the schema into a temp dir and checks every method and field below is still present.
// Everything else in the protocol is ignored.

export const PINNED_CODEX_VERSION = '0.166.0-alpha.5.1';

/** Client -> server requests Longhall sends. */
export const CLIENT_METHODS = ['thread/inject_items', 'thread/unsubscribe', 'initialize', 'thread/start', 'thread/resume', 'thread/list', 'thread/read', 'thread/loaded/list', 'turn/start', 'turn/steer', 'turn/interrupt', 'thread/name/set', 'model/list', 'account/rateLimits/read'] as const;
/** Server -> client requests Longhall answers (approvals surface as Longhall permission cards). */
export const SERVER_REQUESTS = ['mcpServer/elicitation/request', 'item/tool/requestUserInput', 'item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'execCommandApproval', 'applyPatchApproval'] as const;
/** Server notifications Longhall reads. */
export const NOTIFICATIONS = ['thread/started', 'thread/status/changed', 'thread/settings/updated', 'thread/tokenUsage/updated', 'turn/started', 'turn/completed', 'item/started', 'item/completed', 'serverRequest/resolved', 'account/rateLimits/updated', 'thread/compacted', 'error'] as const;

export type AskForApproval = 'untrusted' | 'on-request' | 'never';
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';
export const APPROVAL_POLICIES: AskForApproval[] = ['untrusted', 'on-request', 'never'];
export const SANDBOX_MODES: SandboxMode[] = ['read-only', 'workspace-write', 'danger-full-access'];

export interface ClientInfo { name: string; title: string | null; version: string }
export interface InitializeParams { clientInfo: ClientInfo; capabilities: { experimentalApi: boolean; requestAttestation: boolean; optOutNotificationMethods?: string[] | null } | null }
export interface InitializeResponse { userAgent: string; codexHome: string; platformFamily: string; platformOs: string }

export interface ThreadStatus { type: 'notLoaded' | 'idle' | 'systemError' | 'active'; activeFlags?: ('waitingOnApproval' | 'waitingOnUserInput')[] }
export interface Thread {
  id: string; sessionId: string; parentThreadId: string | null; preview: string; model: string | null; reasoningEffort: string | null;
  createdAt: number; updatedAt: number; status: ThreadStatus; path: string | null; cwd: string; cliVersion: string;
  originator: string | null; name: string | null;
}
export interface ThreadStartParams { model?: string | null; cwd?: string | null; approvalPolicy?: AskForApproval | null; sandbox?: SandboxMode | null; serviceName?: string | null; config?: Record<string, unknown> | null; ephemeral?: boolean | null }
export interface ThreadStartResponse { thread: Thread; model: string; cwd: string; approvalPolicy: unknown; sandbox: unknown; reasoningEffort: string | null }
export interface ThreadResumeParams { threadId: string; excludeTurns?: boolean; model?: string | null; approvalPolicy?: AskForApproval | null; sandbox?: SandboxMode | null }
export interface UserInputText { type: 'text'; text: string; text_elements: unknown[] }
export type UserInput = UserInputText | { type: 'localImage'; path: string };
/** turn/start (0.15.2 sends model / approvalPolicy / sandboxPolicy changed in Longhall): each overrides "this turn and subsequent turns". */
export interface TurnStartParams { threadId: string; input: UserInput[]; effort?: string | null; model?: string | null; approvalPolicy?: AskForApproval | null; sandboxPolicy?: SandboxPolicy | null; summary?: 'auto' | 'concise' | 'detailed' | 'none' | null }
/** Turn-level sandbox: a policy object (camelCase types), unlike the mode string of thread/start and thread/resume. */
export type SandboxPolicy = { type: 'readOnly'; networkAccess?: boolean } | { type: 'workspaceWrite'; writableRoots?: string[]; networkAccess?: boolean; excludeTmpdirEnvVar?: boolean; excludeSlashTmp?: boolean } | { type: 'dangerFullAccess' } | { type: 'externalSandbox'; networkAccess?: 'restricted' | 'enabled' };
export interface Turn { id: string; status: 'completed' | 'interrupted' | 'failed' | 'inProgress'; error: unknown }
export interface TurnInterruptParams { threadId: string; turnId: string }

export interface RateLimitWindow { usedPercent: number; windowDurationMins: number | null; resetsAt: number | null }
export interface RateLimitSnapshot { limitId: string | null; primary: RateLimitWindow | null; secondary: RateLimitWindow | null; credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null; planType: string | null; rateLimitReachedType: string | null }
export interface GetAccountRateLimitsResponse { rateLimits: RateLimitSnapshot; rateLimitsByLimitId: Record<string, RateLimitSnapshot> | null; accountId: string | null }

export interface CommandExecutionRequestApprovalParams { threadId: string; turnId: string; itemId: string; startedAtMs: number; reason?: string | null; command?: string | null; cwd?: string | null; approvalId?: string | null }
export interface FileChangeRequestApprovalParams { threadId: string; turnId: string; itemId: string; startedAtMs: number; reason?: string | null; grantRoot?: string | null }
/** v2 decisions; Longhall uses accept / acceptForSession / decline (never on its own). */
export type ApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel';
/** Legacy (v1) decisions for execCommandApproval / applyPatchApproval. */
export type ReviewDecision = 'approved' | 'approved_for_session' | { denied: { rejection: string } } | 'abort';
