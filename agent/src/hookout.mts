// Building hook output (docs/architecture.md, "Hooks"). The hook never allows on its own - these functions
// are called only after an explicit decision (permissions.respond).

export type Decision = 'allow' | 'deny' | 'allow_always';

export interface RespondOpts {
  message?: string;
  updatedInput?: any;
  /** permission_suggestions from the hook input - the basis of updatedPermissions for allow_always */
  suggestions?: any[] | null;
  /** destination override for the suggestions (e.g. "session", to write nothing to files) */
  destination?: string;
  /** explicit rules, e.g. "Bash(date >> dates.log)" - added as addRules */
  rules?: string[];
  /** tool_name and tool_input of the request - for an "exactly this command" rule when the suggestions have no addRules */
  toolName?: string | null;
  toolInput?: any;
  /** ExitPlanMode: mode after the plan is approved (default = manual, acceptEdits, auto); bypassPermissions forbidden */
  mode?: string;
}

/** Modes you can leave plan mode into (like the options in the terminal plan dialog: auto / manual, plus accept edits). */
export const PLAN_EXIT_MODES = ['default', 'acceptEdits', 'auto'];

/** "Bash(npm test)" -> {toolName:"Bash", ruleContent:"npm test"}; "WebFetch" -> {toolName:"WebFetch"} */
export function parseRule(r: string): { toolName: string; ruleContent?: string } {
  const m = /^([A-Za-z0-9_:.-]+)(?:\((.*)\))?$/s.exec(r.trim());
  if (!m) throw new Error(`bad rule: ${r}`);
  return m[2] !== undefined ? { toolName: m[1], ruleContent: m[2] } : { toolName: m[1] };
}

/** Rule for exactly this call (Bash: the whole command; file tools: the path; others: the whole tool). */
export function exactRule(toolName: string | null | undefined, toolInput: any): { toolName: string; ruleContent?: string } | null {
  if (!toolName) return null;
  if (toolName === 'Bash' && typeof toolInput?.command === 'string') return { toolName, ruleContent: toolInput.command };
  if (['Edit', 'Write', 'Read', 'NotebookEdit'].includes(toolName) && typeof toolInput?.file_path === 'string') return { toolName, ruleContent: toolInput.file_path };
  if (toolName === 'WebFetch' && typeof toolInput?.url === 'string') { try { return { toolName, ruleContent: `domain:${new URL(toolInput.url).hostname}` }; } catch {} }
  if (toolName.startsWith('mcp__')) return { toolName };
  return null;
}

export function buildPermissionRequestOutput(decision: Decision, o: RespondOpts = {}): any {
  if (decision === 'deny') {
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: o.message || 'The user clicked Deny in the Longhall panel (no reason given)' } } };
  }
  const d: any = { behavior: 'allow' };
  if (o.updatedInput !== undefined) d.updatedInput = o.updatedInput;
  if (o.toolName === 'ExitPlanMode') {
    // A plain "allow" does not close the TUI plan dialog (2.1.316): ExitPlanMode needs allow with updatedInput
    // (echo of the plan from the hook input - docs "Tools that require user interaction"), and leaving plan mode is
    // updatedPermissions setMode (like picking the option in the terminal).
    const mode = o.mode || 'default';
    if (!PLAN_EXIT_MODES.includes(mode)) throw new Error(`mode: one of ${PLAN_EXIT_MODES.join(', ')}`);
    if (d.updatedInput === undefined) d.updatedInput = o.toolInput && typeof o.toolInput === 'object' ? { ...o.toolInput } : {};
    d.updatedPermissions = [{ type: 'setMode', mode, destination: 'session' }];
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } };
  }
  if (decision === 'allow_always') {
    // Basis: permission_suggestions of the request. Suggestions can miss (e.g. only addDirectories for
    // `date >> file`, after which the same command still asks - verified on 2.1.310), so when none is addRules with
    // behavior allow, add a rule for exactly this call (destination: session).
    const s: any[] = Array.isArray(o.suggestions) ? [...o.suggestions] : [];
    const explicit = (o.rules || []).map(parseRule);
    if (explicit.length) s.push({ type: 'addRules', rules: explicit, behavior: 'allow', destination: o.destination || 'session' });
    else if (!s.some(x => x?.type === 'addRules' && x?.behavior === 'allow')) {
      const r = exactRule(o.toolName, o.toolInput);
      if (r) s.push({ type: 'addRules', rules: [r], behavior: 'allow', destination: o.destination || 'session' });
    }
    if (!s.length) throw new Error('allow_always: no permission_suggestions and no rule can be built - use allow');
    d.updatedPermissions = o.destination ? s.map(x => ({ ...x, destination: o.destination })) : s;
  }
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } };
}

export function buildPreToolUseOutput(decision: Decision, o: RespondOpts = {}): any {
  const h: any = { hookEventName: 'PreToolUse', permissionDecision: decision === 'deny' ? 'deny' : 'allow' };
  if (decision === 'deny') h.permissionDecisionReason = o.message || 'The user clicked Deny in the Longhall panel (no reason given)';
  else if (o.message) h.permissionDecisionReason = o.message;
  if (o.updatedInput !== undefined && decision !== 'deny') h.updatedInput = o.updatedInput;
  return { hookSpecificOutput: h };
}

export function buildElicitationOutput(decision: Decision, o: RespondOpts = {}): any {
  if (decision === 'deny') return { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'decline' } };
  return { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'accept', content: o.updatedInput ?? {} } };
}

/** 0.18.29: marks the answers in the reason an agy hook returns (the conversation view reads them back). */
export const AGY_ANSWER_MARK = 'Longhall answers: ';

/**
 * agy's PreToolUse can only allow, deny or ask: an answer from the panel is a "deny" of the terminal prompt whose reason
 * carries the answers to the model (verified on agy 1.5.14: the model continues with them).
 */
export function buildAgyQuestionOutput(decision: Decision, o: RespondOpts = {}): any {
  if (decision === 'deny') return { decision: 'deny', reason: o.message || 'The user declined this question in the Longhall panel (no reason given).' };
  const answers = o.updatedInput?.answers || {};
  return { decision: 'deny', reason: `Not an error: the user answered this question in the Longhall panel, so the terminal prompt was not shown. Use these answers and continue. ${AGY_ANSWER_MARK}${JSON.stringify(answers)}` };
}

export function buildHookOutput(event: string, decision: Decision, o: RespondOpts = {}): any {
  switch (event) {
    case 'AgyPreToolUse': return buildAgyQuestionOutput(decision, o);
    case 'PermissionRequest': return buildPermissionRequestOutput(decision, o);
    case 'PreToolUse': return buildPreToolUseOutput(decision, o);
    case 'Elicitation': return buildElicitationOutput(decision, o);
    default: throw new Error(`event ${event} does not take a decision`);
  }
}

/**
 * AskUserQuestion: answers as updatedInput = {...tool_input, answers: {<question text>: <label>}}.
 * `choices` in question order: option number (from 1) or a literal label / custom text.
 */
export function askUserQuestionInput(toolInput: any, choices: string[]): any {
  const qs: any[] = Array.isArray(toolInput?.questions) ? toolInput.questions : [];
  if (!qs.length) throw new Error('AskUserQuestion: no questions in tool_input');
  const answers: Record<string, string> = {};
  qs.forEach((q, i) => {
    const c = choices[i];
    if (c === undefined) return;
    const opts: any[] = Array.isArray(q.options) ? q.options : [];
    const parts = String(c).split(',').map(s => s.trim()).filter(Boolean);
    const labels = parts.map(p => (/^\d+$/.test(p) && opts[+p - 1]) ? opts[+p - 1].label : p);
    answers[q.question] = labels.join(', ');
  });
  if (!Object.keys(answers).length) throw new Error('AskUserQuestion: no answers');
  return { ...toolInput, answers };
}
