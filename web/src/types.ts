// Data shapes from longhall-server (see server/src/tree.mts and docs/architecture.md).
export type SessionState = 'restarting' | 'working' | 'waiting' | 'permission' | 'idle' | 'ended' | 'unknown';

export interface SessionNode {
  openFormIds?: string[];
  /** 0.24.0: account profile the session runs on ("default" = the machine's own logins) */
  profile?: string;
  sessionId: string; name: string | null; cwd: string | null; kind: string; state: SessionState; stateSource: string;
  managed: boolean; adopted: boolean; tmux: { session: string; window: number; pane: string } | null; pid: number | null;
  /** 0.23.32: finished working and not opened by the user since (hub, same in every browser) */
  unseen?: boolean;
  model: string | null; effort: string | null; permissionMode: string | null; lastActivity: string | null;
  remoteControl: boolean | null; claudeVersion: string | null; pending: number; writable: boolean; stale?: boolean;
  role: string | null; orderId: string | null;
  /** 0.18.34: stopped on a plan limit or credits (any tool) */
  limitStop?: { kind: 'credits' | 'limit' | string; message: string; at: string | null; provider: string; resetsAt?: string | null; autoResume?: boolean };
  /** 0.16.30: persona and function of the role ("Sindri", "Builder"); composed by naming.ts per the names setting */
  rolePersona?: string | null; roleTitle?: string | null;
  /** TUI dialog open in the terminal (from a tmux pane capture) - e.g. a permission prompt after a Longhall request expired, a plan, a question */
  dialog?: TuiDialog | null;
  /** draft in the terminal input (e.g. an interrupted prompt restored after Escape) */
  draft?: string | null;
  /** this session's Longhall request that expired while the terminal dialog is still open */
  expiredRequest?: (PermissionRequest & { expiredAt: string; by: string; unapplied?: UnappliedDecision | null }) | null;
  /** 0.16.3: Claude's text above a TUI dialog without a live Longhall request (read from the terminal screen) */
  dialogLead?: string | null;
  lastEvent?: string | null; eventAt?: string | null;
  /** model from the recipe / start flags; `model` = model of the last API request */
  configuredModel?: string | null;
  /** tool (0.11.0): claude | codex (older servers send nothing = claude) */
  tool?: SessionTool;
  /** Codex subagent thread: the parent thread (listed right after it, see `depth`) */
  parentId?: string | null;
  /** nesting depth in the directory list (Codex subagent threads under their parent) */
  depth?: number;
  /** Codex details (null for Claude Code sessions) */
  codex?: CodexSessionInfo | null;
  /** Antigravity details (0.14.0): agy conversation id, execution mode, title from the CLI index */
  agy?: {
    permissionChoices?: { decision: 'yes' | 'no' | 'session'; key: string; label: string }[]; conversationId: string | null; mode: string | null; title: string | null;
    /** 0.23.29: Enter was sent for the dialog on the screen and agy still shows it - only the terminal can answer it */
    answerNotTaken?: boolean;
    /** 0.23.29: a restart (settings change) waits for the end of this turn */
    restartPending?: { changes: Record<string, unknown>; since: string } | null;
    /** 0.23.29: agy runs another model than the recipe says (it did not accept the model flag) */
    modelMismatch?: { configured: string; running: string } | null;
  } | null;
  /** directory the session is grouped by (process / recipe cwd, 0.14.0) */
  groupCwd?: string | null;
  /** session directory relative to its tree node, e.g. "web/" (0.14.0; null = the node itself) */
  relCwd?: string | null;
  /** /clear in this session (0.14.0): pending = ask what the session will work on now */
  cleared?: { from: string | null; at: string | null; pending: boolean } | null;
  /** 0.15.3: model / effort / mode picked while the session worked - the agent applies them live when it is idle again */
  pendingSet?: PendingSet | null;
  /** 0.15.3: context usage - Claude Code's status line (`statusline`) or the Codex rollout (`codex`) */
  context?: { used: number | null; size: number | null; pct: number | null; source: string; at: string | null } | null;
  /** 0.15.3: agents still running in the background (the TUI footer), also after the main turn ended; 0.23.35: shells, monitors, tasks too */
  background?: BackgroundTask[];
}

/** 0.15.7: `name` - a rename picked while the session worked (/rename when it is idle again) */
export type PendingChanges = { model?: string; effort?: string; permissionMode?: string; name?: string };
export interface PendingSet { changes: PendingChanges; at: string; waiting: string | null; failed: { changes: PendingChanges; reason: string; needsRestart: boolean; at: string } | null }
export interface BackgroundTask { kind: string; name: string; label: string; elapsed: string | null; elapsedSec: number | null; tokens: string | null }

export type SessionTool = 'claude' | 'codex' | 'antigravity';

export interface CodexSessionInfo {
  openQuestionCount?: number; restarting?: boolean; restartedAt?: string;
  originator: string | null;
  /** "longhall" for threads Longhall started, otherwise the client that owns the thread (e.g. "Codex Desktop") */
  owner: string | null;
  sandbox: string | null; approvalPolicy: string | null; agentPath: string | null; agentNickname: string | null;
  loaded: boolean; version: string | null;
  /** 0.15.2: settings changed in Longhall that the thread uses from its next turn */
  pending?: { model?: string; effort?: string; approvalPolicy?: string; sandbox?: string } | null;
}

/** preview: 0.16.10 - the highlighted option's preview from the frame next to the options (cut to the terminal's width) */
export interface TuiDialogOption { key: string; label: string; description?: string; selected: boolean; needsText?: boolean; preview?: string }
export interface TuiDialogRow { label: string; value?: string; selected: boolean; num?: number }
/** 0.16.28: or a single lowercase letter a settings screen's footer names ("s" in /model) */
export type TuiNavKey = 'Up' | 'Down' | 'Left' | 'Right' | 'Enter' | 'Escape' | 'Tab' | 'Space' | (string & {});
export interface TuiDialog {
  kind: 'permission' | 'plan' | 'question' | 'trust' | 'menu' | string; id: string; question: string | null; text: string; options: TuiDialogOption[]; footer: string | null;
  /** 0.14.1: rows of a dialog without numbered options (settings, pickers), keys named in the footer, fingerprint without row values */
  rows?: TuiDialogRow[]; keys?: { key: TuiNavKey; label: string }[]; baseId?: string;
  /** 0.16.23 (kind "settings", /permissions): the screen's tabs and a text field the panel may type into */
  tabs?: { label: string; selected: boolean }[];
  /** 0.16.28: which menu - permissions, config, model, resume, mcp-approve */
  family?: string;
  input?: { kind: 'search' | 'text'; value: string | null; placeholder: string | null; focused: boolean } | null;
}

export interface DirNode {
  path: string; name: string; configured: boolean; exists?: boolean; hasClaudeMd?: boolean;
  mcpServers?: { name: string; scope: string }[]; sessions: SessionNode[];
  /** sub-project node (0.14.0): the directory it is nested under (listed right after it) */
  parent?: string | null;
  /** display aliases stripped from the start of session names (basename + configured; servers older than 0.14.0 send none) */
  aliases?: string[];
  /** project markers (CLAUDE.md, .claude, .mcp.json) */
  markers?: string[];
}

/** 0.18.12: a decision sent from the panel that Claude Code did not take (by "unapplied": the dialog stayed) */
export interface UnappliedDecision { decision: string; message: string | null; answers: string[] | null; at: string }

export interface PermissionRequest {
  id: string; sessionId: string | null; event: string; toolName: string | null; toolInput: any; suggestions: any[] | null;
  permissionMode?: string | null; createdAt: string; expiresAt: string; cwd?: string | null;
  /** 0.16.1: Claude's text of the current turn read from the screen (the transcript gets it only after the answer) */
  lead?: string | null;
}

export interface MachineNode {
  name: string; status: 'online' | 'offline' | 'connecting'; since: number; lastError: string | null; info: any; stale: boolean;
  dirs: DirNode[]; permissions: PermissionRequest[]; sessionsAt: number | null;
  /** 0.17.1: Claude Code login on the machine (null = not checked yet or an older agent) */
  claudeAuth?: ClaudeAuthView | null;
}

/** 0.17.1: `claude auth status` of a machine as the hub sees it (server/src/claudeauth.mts) */
export interface ClaudeAuthView {
  state: 'ok' | 'expiring' | 'expired' | 'unknown';
  loggedIn: boolean | null; expiresAt: string | null; daysLeft: number | null; email: string | null; checkedAt: string; error: string | null;
}

/** 0.18.24: a file Claude delivered with SendUserFile (k = index in that result, addresses it in /image?line=&file=k) */
export interface SentFile { k: number; path: string; size: number | null; mediaType: string | null; isImage: boolean }

export type Block =
  | { kind: 'async_question'; id: string; questions: { title: string; options: string[] }[] }
  | { kind: 'text'; text: string }
  /** shown: 0.16.21 - a thinking update Claude Code shows in the terminal as text (thinkingDisplay "updates") */
  | { kind: 'thinking'; text: string; shown?: boolean }
  | { kind: 'tool_use'; id: string; name: string; input: any }
  /** answers: 0.16.21 - the answers of an AskUserQuestion (toolUseResult.answers), question -> answer */
  | { kind: 'tool_result'; toolUseId: string; content: string; isError: boolean; images?: { n: number; mediaType: string | null }[]; answers?: Record<string, string>; files?: SentFile[] }
  | { kind: 'image'; mediaType: string | null; n?: number };

export interface Entry {
  line: number; uuid: string | null; parentUuid: string | null; type: 'user' | 'assistant' | 'system' | 'attachment' | 'other';
  rawType: string | null; subtype?: string | null; timestamp: string | null; isSidechain: boolean; isMeta?: boolean; isCompactSummary?: boolean;
  messageId?: string | null; blocks: Block[]; usage?: any; model?: string | null; stopReason?: string | null;
  request?: { model: string | null; effort: string | null; querySource: string | null }; text?: string | null;
  /** Codex (0.11.0): system entry with subtype "subagent" - the spawned subagent thread */
  subagent?: { threadId: string | null; path: string | null; kind: string | null } | null;
}

// ---------- Codex (0.11.0, server/src/codexsvc.mts) ----------
export interface CodexLimitWindow { usedPercent: number; windowMinutes: number | null; resetsAt: string | null }
export interface CodexMeter {
  key: string; label: string; limitId: string | null; planType: string | null;
  primary: CodexLimitWindow | null; secondary: CodexLimitWindow | null;
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null; reached: string | null;
  source: 'live' | 'rollout'; asOf: string; ageSec: number; stale: boolean; machines: string[]; note: string | null;
}
export interface CodexLimits {
  meters: CodexMeter[];
  machines: { machine: string; installed: boolean | null; live: any; rollout: any; error: string | null; at: string | null }[];
  unsupported: { machine: string; reason: string }[];
  at: string; note: string | null;
}
export interface CodexTokens { input?: number; cachedInput?: number; cacheWriteInput?: number; output?: number; reasoningOutput?: number; total?: number }
export interface CodexThreadUsage {
  machine: string; sessionId: string; name: string | null; cwd: string | null; parentId: string | null; model: string | null;
  originator: string | null; tokens: CodexTokens; requests: number; last: string | null;
}
export interface CodexUsageView { days: number; machines: any[]; threads: CodexThreadUsage[]; at: string }
export interface CodexModel { id: string; displayName: string | null; description: string | null; isDefault: boolean; hidden: boolean; defaultEffort: string | null; efforts: string[] }

// ---------- order board (server/src/orders.mts) ----------
export type OrderStatus = 'new' | 'in_progress' | 'waiting' | 'review' | 'done' | 'cancelled';

export interface OrderUsage { lu: number; usd: number; pctWeekLu: number; pctWeekUsd: number; messages: number; subagentsLu?: number; calibration?: string; at: string }

export interface Order {
  id: number; title: string; brief: string; role: string | null; machine: string; cwd: string;
  model: string | null; effort: string | null; permissionMode: string | null; worktreeMode: boolean | null;
  status: OrderStatus; statusLabel: string; sessionId: string | null; sessionCwd: string | null; worktree: string | null;
  result: string | null; resultAt: string | null; links: { label?: string; url: string }[]; taskUrl: string | null;
  createdBy: 'user' | 'dispatcher' | 'routine'; actor: string | null; test: boolean; usage: OrderUsage | null; lastState: string | null; error: string | null;
  createdAt: string; updatedAt: string; startedAt: string | null; closedAt: string | null;
  /** order created by a Longhall routine, and the moment it exceeded its max runtime */
  routineId?: number | null; timeoutAt?: string | null;
}

export interface OrderEvent { id: number; at: string; type: string; from: string | null; to: string | null; actor: string; data: any }

export interface RoleInfo {
  name: string; displayName: string | null; description: string | null; model: string | null; effort: string | null; version: string | null;
  /** 0.16.30: character name, the function shown next to it and "Persona · Title" (null without a persona) */
  persona?: string | null; title?: string | null; label?: string | null;
  hasRolePrompt: boolean; hasAgent: boolean; skills: string[]; hasHooks: boolean; worktree: boolean; reportMarker: string; defaultPermissionMode: string | null;
  /** 0.16.29: built-in or from the armory (roles/<name>/), the role it extends, the resolved chain, its permission rules, why it cannot start */
  source?: 'builtin' | 'armory'; armory?: string | null; extends?: string | null; chain?: string[]; permissions?: { allow: string[]; deny: string[] }; error?: string;
}

// ---------- Longhall routines (server/src/routines.mts, routinesvc.mts) ----------
export type RoutineResult = 'started' | 'skipped_running' | 'skipped_limit' | 'failed'
  // 0.15.0 session runs
  | 'running' | 'ok' | 'timeout' | 'start_failed' | 'skipped_offline' | 'ended'
  // 0.17.1
  | 'auth_expired'
  // 0.22.0: a stop threshold of a usage limit was reached (turn interrupted, session left open)
  | 'stopped_limit';

/** 0.15.0: a session routine - every run is a Longhall session with the armory prompt file as its first message */
export interface RoutineSession {
  machine: string; cwd: string; model: string | null; effort: string | null; permissionMode: string | null;
  /** 0.24.0: account profile of the runs (null = the machine's own logins) */
  profile?: string | null;
  skipPermissions: boolean; allowedTools: string[]; disallowedTools: string[];
  prompt: { armory: string; path: string };
  /** 0.15.1: environment of the session and steps; pre / post shell steps around the session */
  env?: Record<string, string>; pre?: string | null; post?: string | null; postAlways?: boolean; stepTimeoutMin?: number;
  /** 0.29.0: after a successful post step the hub sends a message file to this session */
  deliver?: RoutineDeliver | null;
}
/** 0.29.0: target session and message file of a routine's delivery */
export interface RoutineDeliver { machine: string; sessionId: string; file: string | null; kind: 'result' | 'blocker' | 'question' | 'fyi' }
/** 0.29.0: the delivery of one run: ok (typed into the session), queued (inbox), none (no file), failed */
export interface RoutineDeliverRecord {
  startedAt: string; endedAt?: string | null; status?: 'ok' | 'queued' | 'none' | 'failed' | null; target: string; kind: string;
  path?: string | null; chars?: number | null; inboxId?: number | null; note?: string | null; error?: string | null;
}
/** 0.15.1: one pre / post step of a run (output = the last 8 KB of stdout + stderr) */
export interface RoutineStep {
  startedAt: string; endedAt?: string | null; exitCode?: number | null; signal?: string | null; timedOut?: boolean;
  ms?: number | null; output?: string; truncated?: boolean; error?: string | null;
}
export interface RoutineRunUsage {
  tokens?: Record<string, number> | null; lu: number; usd: number; usdUnknown?: boolean; pctWeekLu: number | null; pctWeekUsd?: number | null;
  model: string | null; messages?: number | null; subagentsLu?: number; at: string; tool?: string;
}
export interface RoutinePrompt {
  armory: string; path: string; content: string; sha: string | null; source: 'file' | 'snapshot' | null; readAt: string | null;
  node: string | null; online: boolean; exists: boolean; error?: string | null;
}

export interface RoutineTemplate {
  title: string; brief: string; machine: string; cwd: string; role: string | null;
  model: string | null; effort: string | null; permissionMode: string | null; worktree: boolean | null;
}

/** 0.16.26: the parts of a session routine that run outside Claude Code's permission checks (as last approved) */
export interface RoutineSurface { machine: string; cwd: string; pre: string | null; post: string | null; postAlways: boolean; allowedTools: string[]; env: Record<string, string>; deliver?: RoutineDeliver | null }
/** 0.16.26: dispatcher changes awaiting the user's approval; `before` = what the user approved (null = never) */
export interface RoutineApproval { pending: true; changedAt: string; changedBy: string; fields: string[]; before?: RoutineSurface | null }

export interface RoutineView {
  id: number; name: string; cron: string; tz: string; schedule: string; template: RoutineTemplate | null;
  /** 0.15.0: session routines (kind "session") vs order routines */
  kind?: 'session' | 'order'; session?: RoutineSession | null;
  prompt?: { armory: string; path: string; sha: string | null; readAt: string | null; bytes: number | null } | null;
  maxAgeHours?: number | null; lastOkAt?: string | null;
  enabled: boolean; maxConcurrent: number; skipIfRunning: boolean; limitThresholdPct: number | null;
  /** 0.13.0: the plan limit the threshold applies to; null = the Anthropic weekly limit */
  limitId?: string | null;
  /** 0.22.0: the effective limit rules (a new hub always sends them; older data: derived from the threshold) */
  limitRules?: RoutineLimitRule[];
  /** 0.22.0: retry a run skipped at a limit within this many hours (null = off) */
  limitRetryHours?: number | null;
  /** 0.22.0: a pending retry of a skipped run */
  limitRetry?: { tickAt: string; until: string; nextTryAt: string } | null;
  /** 0.26.15: one run per limit window before the reset, while the limit is below belowPct (null = off) */
  resetUse?: RoutineResetUse | null;
  /** 0.26.15: the window (reset time) of the last run before the reset */
  resetUseLast?: string | null;
  maxRuntimeMin: number | null; closeSession: boolean; test: boolean;
  nextRunAt: string | null; lastRunAt: string | null; lastResult: RoutineResult | string | null; lastOrderId: number | null;
  createdBy: string; createdAt: string; updatedAt: string;
  /** 0.16.26: dispatcher changes awaiting approval (runs are skipped until then) */
  approval?: RoutineApproval | null;
  runs7d: Record<string, number>; running: number;
  usage7d: { orders: number; runs?: number; lu: number; usd: number; pctWeek: number; pctPerRun: number | null };
}

/** 0.22.0: one usage limit rule of a routine */
/** 0.26.15: use what is left before the reset */
export interface RoutineResetUse { limitId: string; hours: number; belowPct: number }
export interface RoutineLimitRule { limitId: string; skipAtPct: number | null; stopAtPct: number | null }
/** 0.22.0: a limit reading stored with a run (`data.limits`) */
export interface RoutineRunLimit { limitId: string; label?: string | null; pct: number | null; skipAtPct?: number | null; stopAtPct?: number | null; source?: string | null; at?: string | null }

export interface RoutineRun {
  id: number; at: string; trigger: 'cron' | 'manual' | string; result: string; resultLabel: string; reason: string | null;
  orderId: number | null; outcome: string | null; outcomeAt: string | null;
  /** 0.15.0 session runs */
  machine?: string | null; sessionId?: string | null; startedAt?: string | null; endedAt?: string | null;
  promptSha?: string | null; promptSource?: 'file' | 'snapshot' | null; usage?: RoutineRunUsage | null; summary?: string | null;
  /** 0.15.1 */
  steps?: { pre: RoutineStep | null; post: RoutineStep | null; deliver?: RoutineDeliverRecord | null } | null;
  /** 0.22.0: e.g. the limit readings of the check (`limits`) */
  data?: { limits?: RoutineRunLimit[]; [k: string]: unknown } | null;
}

export interface RoutineDetail extends RoutineView {
  runs: RoutineRun[];
  orders: { id: number; title: string; status: OrderStatus; sessionId: string | null; createdAt: string; usage: OrderUsage | null; error: string | null }[];
}

export interface LimitReading {
  pct: number | null; at: string | null; machine: string | null; resetsAt: string | null;
  source: 'statusline' | 'probe' | 'codex-rollout' | 'codex-appserver' | 'override' | 'none'; overrideUntil?: string | null; readings?: number;
  /** 0.13.0: the limit this summary is about and its label */
  limitId?: string; label?: string | null; stale?: boolean;
}

// ---------- plan limits of every provider (0.13.0, agent/src/limits/model.mts, server/src/limits.mts) ----------
export type LimitSourceKind = 'statusline' | 'codex-rollout' | 'codex-appserver' | 'probe';
export interface LimitSource { kind: LimitSourceKind | string; machine: string; sessionId?: string | null }
export interface PlanLimit {
  provider: string; account: string | null; tool: string; limitId: string; label: string; group: string | null; models: string[];
  window: { minutes: number | null; kind: '5h' | 'week' | 'other' }; plan: string | null; order: number | null;
  usedPct: number | null; resetsAt: string | null; state: 'ok' | 'expired';
  value: { usedPct: number; at: string; source: LimitSource } | null;
  fresh: { at: string; source: LimitSource } | null;
  ageSec: number | null; stale: boolean; readings: number; machines: string[];
  last: { usedPct: number; resetsAt: string | null; at: string } | null;
}
export interface ProbeStatus {
  provider: string; machine: string | null; enabled: boolean; running: boolean; status: string | null; error: string | null;
  lastRunAt: string | null; lastOkAt: string | null; nextAllowedAt: string | null; why: string | null;
}
export interface PlanLimitsProvider { provider: string; label: string; tool: string | null; limits: PlanLimit[]; probe: ProbeStatus }
export interface PlanLimitsView {
  at: string; providers: PlanLimitsProvider[]; probing: string[]; polledAt: string | null; defaultLimitId: string;
  machines: { machine: string; online: boolean; protocol: number | null; readings: number; error: string | null }[];
}

// ---------- adding machines (server/src/bootstrap.mts, machinesvc.mts) ----------
export interface BootstrapStep { step: 'bundle' | 'probe' | 'upload' | 'install' | 'connect' | string; status: 'running' | 'ok' | 'failed' | 'skipped'; message: string; at: string; detail?: any }
export interface BootstrapJob {
  id: string; machine: string; status: 'running' | 'ok' | 'failed'; steps: BootstrapStep[]; startedAt: string; finishedAt: string | null;
  missing?: { what: string; hint: string }[]; error?: string;
}

export interface MachineEntry {
  name: string; type: string; status: string; since: number; lastError: string | null; info: any;
  source: 'panel' | 'config'; removable: boolean; bootstrap: { prefix: string | null; host: string; user: string; [k: string]: any } | null;
}

// ---------- notifications (server/src/notify.mts) ----------
export type NoticeKind = 'permission' | 'review' | 'failure' | 'limit';
export interface Notice { id: number; at: string; kind: NoticeKind; key: string; title: string; body: string | null; url: string | null }
