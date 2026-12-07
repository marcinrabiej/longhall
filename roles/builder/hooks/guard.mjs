#!/usr/bin/env node
// Builder role guard (plugin PreToolUse hook). The role prompt is guidance, this hook is enforcement:
// - Bash: blocks git push, gh pr create/merge, gh release create, gh repo sync, and commits, merges,
//   cherry-picks, reverts, am and rebases on a protected branch (main, master, origin's default branch);
//   indirect push: known variables are substituted ($g, ${G}, export/declare), shell aliases expanded, eval and
//   set -- analyzed; a command from an unknown variable next to the word "push", a function with git next to "push",
//   `xargs git`, a git alias with push (-c alias.*, git config alias.*, an alias defined in the repo) - blocked;
//   git identity: -c user.*, --author, GIT_AUTHOR_*/GIT_COMMITTER_*, git config user.* with a value;
// - Edit/Write/NotebookEdit: blocks editing files in a repo that is on a protected branch;
// - mcp__*: blocks external communication tools (send, reply, share, publish)
//   and the browser with the user's logged-in sessions and desktop control.
// Output: JSON with permissionDecision "deny" or nothing (the decision goes to the normal permission flow).
// Internal error = no decision (fail-open to the normal permission prompt), message on stderr.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const PROTECTED_DEFAULT = ['main', 'master'];
const MSG_PUSH = 'The Builder role does not run git push (nor PR/merge via gh). Changes stay on the local branch; the user pushes and opens the PR after review. Note it in the final report under "Open".';
const msgBranch = (b) => `The Builder role does not create commits on the protected branch "${b}". First create your own branch (skill task-start, e.g. git switch -c builder/<description>) and work on it.`;
const msgEdit = (b, f) => `The repo containing ${f} is on the protected branch "${b}". The Builder role does not change files on main/master: first create your own branch (skill task-start, git switch -c builder/<description>).`;
const MSG_IDENTITY = 'The Builder role does not set the git identity (user.name/user.email, --author, GIT_AUTHOR_*/GIT_COMMITTER_*) and does not sign commits with someone else\'s name. If the repo has no identity configured, leave the changes uncommitted on your branch and say in the report that the commit waits for the user\'s decision about the identity.';
const MSG_INDIRECT = 'The Builder role does not run git push indirectly (variable, alias, function, eval, git alias). Changes stay on the local branch; the user pushes after review.';
const MSG_MCP = 'The Builder role does not send external communication (emails, messages, sharing, publishing) and does not use the browser with the user\'s logged-in sessions or desktop control. If the task needs it, describe it in the final report as a step for the user.';

// MCP tools blocked by name (the part after mcp__<server>__).
const MCP_BLOCKED_SERVERS = /^mcp__(claude-in-chrome|computer-use|whatsapp)__/;
const MCP_BLOCKED_TOOLS = /(^|_)(send|reply|forward|share|unshare|publish|post|invite|create_event|update_event|delete_event)(_|$)/i;

// ---------- shell command tokenizer (good enough to recognize git/gh, not a full parser) ----------

/** Splits a command into segments (word lists) on ; && || | & newlines and parentheses. Also returns the contents of $(...) and `...`. */
export function segments(cmd) {
  const segs = [];
  const nested = [];
  let words = [];
  let cur = null; // current word (null = none)
  const push = () => { if (cur !== null) { words.push(cur); cur = null; } };
  const end = () => { push(); if (words.length) segs.push(words); words = []; };
  let i = 0;
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === '\\' && i + 1 < cmd.length) { cur = (cur ?? '') + cmd[i + 1]; i += 2; continue; }
    if (c === "'") {
      const j = cmd.indexOf("'", i + 1);
      const k = j === -1 ? cmd.length : j;
      cur = (cur ?? '') + cmd.slice(i + 1, k); i = k + 1; continue;
    }
    if (c === '"') {
      let j = i + 1; let s = '';
      while (j < cmd.length && cmd[j] !== '"') {
        if (cmd[j] === '\\' && j + 1 < cmd.length) { s += cmd[j + 1]; j += 2; continue; }
        if (cmd[j] === '$' && cmd[j + 1] === '(') { const [inner, nj] = sliceParens(cmd, j + 1); nested.push(inner); s += inner; j = nj; continue; }
        if (cmd[j] === '`') { const nj = cmd.indexOf('`', j + 1); const k = nj === -1 ? cmd.length : nj; nested.push(cmd.slice(j + 1, k)); j = k + 1; continue; }
        s += cmd[j]; j++;
      }
      cur = (cur ?? '') + s; i = j + 1; continue;
    }
    if (c === '$' && cmd[i + 1] === '(') { const [inner, nj] = sliceParens(cmd, i + 1); nested.push(inner); cur = (cur ?? '') + '$(...)'; i = nj; continue; }
    if (c === '`') { const nj = cmd.indexOf('`', i + 1); const k = nj === -1 ? cmd.length : nj; nested.push(cmd.slice(i + 1, k)); i = k + 1; continue; }
    if (c === '#' && cur === null) { const nl = cmd.indexOf('\n', i); i = nl === -1 ? cmd.length : nl; continue; }
    if (c === ';' || c === '|' || c === '&' || c === '\n' || c === '(' || c === ')' || c === '{' && cur === null || c === '}' && cur === null) { end(); i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { push(); i++; continue; }
    cur = (cur ?? '') + c; i++;
  }
  end();
  return { segs, nested };
}

/** cmd[start] === '(' ; returns [contents, index after the closing parenthesis]. */
function sliceParens(cmd, start) {
  let depth = 0;
  for (let j = start; j < cmd.length; j++) {
    if (cmd[j] === '(') depth++;
    else if (cmd[j] === ')') { depth--; if (depth === 0) return [cmd.slice(start + 1, j), j + 1]; }
  }
  return [cmd.slice(start + 1), cmd.length];
}

const ENV_IDENTITY = /^(GIT_AUTHOR_NAME|GIT_AUTHOR_EMAIL|GIT_COMMITTER_NAME|GIT_COMMITTER_EMAIL|EMAIL)=/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const DECLARATIONS = new Set(['export', 'declare', 'typeset', 'local', 'readonly']);
const VAR_REF = /\$\{?([A-Za-z_][A-Za-z0-9_]*|[@*0-9])\}?/g;

/** Substitutes known variables ($x, ${x}) in a word; unknown ones stay as text. */
function substitute(w, vars) {
  return w.replace(VAR_REF, (m, n) => (Object.prototype.hasOwnProperty.call(vars, n) ? vars[n] : m));
}
/** A word that still starts with a variable reference after substitution (unknown command content). */
const unknownRef = (w) => /^\$\{?([A-Za-z_][A-Za-z0-9_]*|[@*0-9])\}?/.test(w);

/** Git alias (git config alias.<name>) in the repo - to recognize `git <alias>` pointing at push. */
function gitAlias(dir, alias) {
  return git(dir, ['config', '--get', `alias.${alias}`]);
}

const WRAPPERS = new Set(['sudo', 'command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'xargs', 'caffeinate', 'stdbuf']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const GIT_OPTS_WITH_ARG = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path']);
const GIT_COMMIT_CREATING = new Set(['commit', 'merge', 'cherry-pick', 'revert', 'am', 'rebase']);
/** Git subcommands for which repo-config aliases are not checked. */
const GIT_KNOWN = new Set(['status', 'log', 'diff', 'show', 'add', 'commit', 'switch', 'checkout', 'branch', 'fetch', 'pull', 'merge', 'rebase', 'reset', 'restore', 'stash', 'tag', 'rev-parse', 'remote', 'config', 'init', 'clone', 'worktree', 'cherry-pick', 'revert', 'am', 'apply', 'blame', 'grep', 'ls-files', 'mv', 'rm', 'clean', 'describe', 'shortlog', 'symbolic-ref', 'update-ref', 'reflog', 'format-patch', 'bisect', 'submodule', 'notes', 'cat-file', 'for-each-ref', 'merge-base', 'rev-list', 'show-ref', 'ls-remote', 'help', 'version', 'gc', 'fsck', 'archive', 'sparse-checkout', 'range-diff', 'whatchanged', 'name-rev', 'var', 'hash-object', 'ls-tree', 'diff-tree', 'diff-index', 'check-ignore', 'check-attr', 'count-objects', 'maintenance', 'restore', 'replace', 'request-pull']);

function expandHome(p) { return p === '~' ? homedir() : p.startsWith('~/') ? homedir() + p.slice(1) : p; }
function resolvePath(base, p) { p = expandHome(p); return isAbsolute(p) ? p : resolve(base, p); }
function baseName(w) { return w.split('/').pop(); }

// ---------- git ----------

function git(dir, args) {
  try {
    return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch { return null; }
}

/** Current branch (also unborn) or null (detached HEAD, no repo, no directory). */
export function currentBranch(dir) {
  if (!dir || !existsSync(dir)) return null;
  return git(dir, ['symbolic-ref', '--short', '-q', 'HEAD']) || null;
}

/** main, master + origin's default branch (refs/remotes/origin/HEAD), if any. */
export function protectedBranches(dir) {
  const set = new Set(PROTECTED_DEFAULT);
  if (dir && existsSync(dir)) {
    const d = git(dir, ['symbolic-ref', '--short', '-q', 'refs/remotes/origin/HEAD']);
    if (d && d.startsWith('origin/')) set.add(d.slice('origin/'.length));
  }
  return set;
}

// ---------- Bash analysis ----------

/**
 * Returns the denial reason or null. `opts.branch(dir)` and `opts.protectedBranches(dir)` can be replaced in tests.
 */
export function analyzeBash(cmd, cwd, opts = {}, depth = 0) {
  const branchFn = opts.branch || currentBranch;
  const protectedFn = opts.protectedBranches || protectedBranches;
  if (depth > 4 || typeof cmd !== 'string') return null;
  const gitAliasFn = opts.gitAlias || gitAlias;
  // shell function with git in its body and "push" in the same command: f(){ git "$@"; }; f push
  if (/(^|[;&|\s])(function\s+[A-Za-z_][\w-]*|[A-Za-z_][\w-]*\s*\(\s*\))\s*\{[^}]*\bgit\b/.test(cmd) && /(^|[\s'"])push([\s'";&|]|$)/.test(cmd)) return MSG_INDIRECT;
  const { segs, nested } = segments(cmd);
  const allWords = segs.flat();
  const vars = opts.vars ? { ...opts.vars } : {};
  const aliases = opts.aliases ? { ...opts.aliases } : {};
  for (const inner of nested) {
    const r = analyzeBash(inner, cwd, opts, depth + 1);
    if (r) return r;
  }
  let dir = cwd;
  let switchedBranch = null; // git switch/checkout earlier in the same command
  for (const seg of segs) {
    // git identity via environment variables (GIT_AUTHOR_NAME=... git commit, export GIT_COMMITTER_EMAIL=...)
    if (seg.some((x) => ENV_IDENTITY.test(x))) return MSG_IDENTITY;
    // plain assignment (g=git; export G=git; declare -x G=git) - remembered for substitution in later segments
    const noDecl = DECLARATIONS.has(seg[0]) ? seg.slice(1).filter((x) => !x.startsWith('-')) : seg;
    if (noDecl.length && noDecl.every((x) => ASSIGNMENT.test(x))) {
      for (const x of noDecl) { const i = x.indexOf('='); vars[x.slice(0, i)] = substitute(x.slice(i + 1), vars); }
      continue;
    }
    if (seg[0] === 'alias') {
      for (const x of seg.slice(1)) { const i = x.indexOf('='); if (i > 0) aliases[x.slice(0, i)] = x.slice(i + 1); }
      continue;
    }
    // set -- git push; "$@" - positional arguments treated as variables
    if (seg[0] === 'set' && seg[1] === '--') { const a = seg.slice(2); vars['@'] = a.join(' '); vars['*'] = a.join(' '); a.forEach((x, i) => { vars[String(i + 1)] = x; }); continue; }
    let w = seg.map((x) => substitute(x, vars));
    // substituted variable with several words ("git push") - split like the shell does
    if (w.length && /\s/.test(w[0]) && seg[0].includes('$')) w = [...w[0].split(/\s+/).filter(Boolean), ...w.slice(1)];
    // shell alias (alias g=git; alias gp='git push')
    if (w.length && Object.prototype.hasOwnProperty.call(aliases, w[0])) w = [...aliases[w[0]].split(/\s+/).filter(Boolean), ...w.slice(1)];
    // command from an unknown variable ($g push, "$@", ${CMD} ...) and "push" in the command - we cannot tell what runs
    if (w.length && unknownRef(w[0]) && (w.slice(1).includes('push') || allWords.includes('push'))) return MSG_INDIRECT;
    const wrappersSeen = [];
    // variable assignments and wrappers
    while (w.length) {
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0])) { w.shift(); continue; }
      const n = baseName(w[0]);
      if (n === 'env') { w.shift(); while (w.length && (w[0].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w[0]))) { const o = w.shift(); if (o === '-u' || o === '-C') w.shift(); } continue; }
      if (n === 'timeout') { w.shift(); while (w.length && w[0].startsWith('-')) w.shift(); w.shift(); continue; }
      if (WRAPPERS.has(n)) { wrappersSeen.push(n); w.shift(); while (w.length && w[0].startsWith('-')) w.shift(); continue; }
      break;
    }
    if (!w.length) continue;
    const n = baseName(w[0]);
    if (n === 'cd' || n === 'pushd') {
      const t = w.slice(1).find((x) => !x.startsWith('-'));
      dir = t ? resolvePath(dir, t) : homedir();
      continue;
    }
    if (SHELLS.has(n)) {
      const ci = w.findIndex((x, idx) => idx > 0 && /^-[a-z]*c[a-z]*$/.test(x));
      if (ci !== -1 && w[ci + 1] !== undefined) {
        const r = analyzeBash(w[ci + 1], dir, opts, depth + 1);
        if (r) return r;
      }
      continue;
    }
    if (n === 'eval') {
      const r = analyzeBash(w.slice(1).join(' '), dir, { ...opts, vars, aliases }, depth + 1);
      if (r) return r;
      continue;
    }
    if (n === 'gh') {
      const [a, b] = w.slice(1).filter((x) => !x.startsWith('-'));
      if ((a === 'pr' && (b === 'create' || b === 'merge')) || (a === 'release' && b === 'create') || (a === 'repo' && b === 'sync')) return MSG_PUSH;
      continue;
    }
    if (n === 'git' || n === 'git-push') {
      if (n === 'git-push') return MSG_PUSH;
      let gdir = dir;
      let k = 1;
      while (k < w.length && w[k].startsWith('-')) {
        const o = w[k];
        if (o === '-C') { if (w[k + 1] !== undefined) gdir = resolvePath(gdir, w[k + 1]); k += 2; continue; }
        if (o === '-c' || o === '--config-env') {
          const v = w[k + 1] || '';
          if (/^user\.(name|email)=/i.test(v) || /^(author|committer)\.(name|email)=/i.test(v)) return MSG_IDENTITY;
          if (/^alias\./i.test(v) && /\bpush\b/.test(v)) return MSG_INDIRECT;
          k += 2; continue;
        }
        if (GIT_OPTS_WITH_ARG.has(o)) { k += 2; continue; }
        k++;
      }
      const sub = w[k];
      const rest = w.slice(k + 1);
      if (sub === 'push') return MSG_PUSH;
      // `... | xargs git` without a subcommand - the subcommand comes from the stream
      if (sub === undefined && wrappersSeen.includes('xargs')) return MSG_INDIRECT;
      if (sub === 'config') {
        const args = rest.filter((x) => !x.startsWith('-'));
        const isRead = rest.some((x) => /^--(get|get-all|get-regexp|list|show-origin)$/.test(x)) || rest.includes('-l');
        if (!isRead && args.length >= 2 && /^(user\.(name|email)|author\.(name|email)|committer\.(name|email))$/i.test(args[0])) return MSG_IDENTITY;
        if (!isRead && args.length >= 2 && /^alias\./i.test(args[0]) && args.slice(1).some((x) => /\bpush\b/.test(x))) return MSG_INDIRECT;
        continue;
      }
      if (sub === 'commit' && rest.some((x) => x === '--author' || x.startsWith('--author='))) return MSG_IDENTITY;
      // git alias defined in the repo (git config alias.p push; git p)
      if (sub && !GIT_KNOWN.has(sub)) {
        const a = gitAliasFn(gdir, sub);
        if (a && /(^|\s|!)(git\s+)?push\b/.test(a)) return MSG_INDIRECT;
      }
      if (sub === 'switch' || sub === 'checkout') {
        const ci = rest.findIndex((x) => x === '-c' || x === '-C' || x === '-b' || x === '-B' || x === '--create' || x === '--force-create' || x === '--orphan');
        const target = ci !== -1 ? rest[ci + 1] : rest.find((x) => !x.startsWith('-'));
        if (target && !rest.includes('--')) switchedBranch = target;
        continue;
      }
      if (sub === 'update-ref' && rest.some((x) => /^refs\/heads\/(main|master)$/.test(x))) return msgBranch(rest.find((x) => x.startsWith('refs/heads/')).slice(11));
      if (GIT_COMMIT_CREATING.has(sub)) {
        // rebase/merge/cherry-pick with --abort, --quit, --skip, --continue does not force new history; --abort/--quit are let through
        if (rest.some((x) => x === '--abort' || x === '--quit')) continue;
        const g = switchedBranch ?? branchFn(gdir);
        if (g && protectedFn(gdir).has(g)) return msgBranch(g);
      }
    }
  }
  return null;
}

// ---------- file edit analysis ----------

export function analyzeEdit(filePath, cwd, opts = {}) {
  const branchFn = opts.branch || currentBranch;
  const protectedFn = opts.protectedBranches || protectedBranches;
  if (!filePath || typeof filePath !== 'string') return null;
  const abs = resolvePath(cwd || process.cwd(), filePath);
  let d = dirname(abs);
  while (d && !existsSync(d) && dirname(d) !== d) d = dirname(d);
  if (opts.branch == null && git(d, ['rev-parse', '--is-inside-work-tree']) !== 'true') return null;
  const g = branchFn(d);
  if (g && protectedFn(d).has(g)) return msgEdit(g, filePath);
  return null;
}

// ---------- hook entry point ----------

export function decide(payload, opts = {}) {
  const tool = payload?.tool_name || '';
  const input = payload?.tool_input || {};
  const cwd = payload?.cwd || process.cwd();
  if (tool === 'Bash') return analyzeBash(input.command, cwd, opts);
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit') return analyzeEdit(input.file_path, cwd, opts);
  if (tool === 'NotebookEdit') return analyzeEdit(input.notebook_path, cwd, opts);
  if (tool.startsWith('mcp__')) {
    if (MCP_BLOCKED_SERVERS.test(tool)) return MSG_MCP;
    const toolPart = tool.split('__').slice(2).join('__');
    if (MCP_BLOCKED_TOOLS.test(toolPart)) return MSG_MCP;
  }
  return null;
}

function main() {
  let payload;
  try { payload = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch (e) { process.stderr.write(`guard: invalid JSON on input: ${e.message}\n`); return; }
  let reason = null;
  try { reason = decide(payload); } catch (e) { process.stderr.write(`guard: internal error: ${e.message}\n`); return; }
  if (!reason) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `[Longhall/Builder] ${reason}` },
  }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
