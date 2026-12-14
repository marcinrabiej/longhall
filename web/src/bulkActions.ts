// 0.27.1 (owner, 8.12.2026: "Deploy all and Approve all, two separate buttons at the top; routines to approve on top,
// with Approve all"): the data side of the bulk actions. Deploy all deploys GET /api/armory/library/pending as one
// reviewed list (POST /api/armory/library/deploy with its hash, so a list that changed meanwhile is refused); Approve
// all accepts every open proposal that can be accepted without overwriting (a conflict or an unreachable armory is
// left for its own page); routines awaiting approval are approved one by one with the version on screen (changedAt).
import { drawerModel, type Pending } from './libedit.ts';
import type { RoutineView } from './types.ts';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What the Deploy all dialog lists: per machine the changes (at most `max` lines each), machines left out and why. */
export function deployAllPlan(p: Pending, max = 8) {
  const d = drawerModel(p);
  return {
    count: p.count,
    canDeploy: d.canDeploy,
    blocked: d.blocked,
    machines: d.machines.map(m => ({ node: m.node, count: m.count, lines: m.items.slice(0, max).map(i => i.text), more: Math.max(0, m.items.length - max) })),
    skipped: d.skipped.map(s => s.text),
  };
}

/** The bar's deploy line: "3 changes waiting for deploy on mac, claude-remote" (null = nothing waits). */
export function deployAllText(p: Pending | null): string | null {
  if (!p || !p.count) return null;
  const nodes = [...new Set(p.items.map(i => i.node))];
  return `${plural(p.count, 'change')} waiting for deploy${nodes.length ? ` on ${nodes.join(', ')}` : ''}`;
}

export interface ProposalRow { id: number; title: string; status: string; armory?: string; files: { path: string; action: string }[] }
/** A proposal an accept would undo (its content is in the armory now and it was accepted after this one was made). */
export interface ChangedBy { path: string; id: number; title: string; decidedAt?: string }
/**
 * One proposal of Approve all: accepted (ok), closed as replaced by a newer proposal of the same files (replacedBy),
 * or left for the user and why (conflict: a newer armory change; overlap: a newer open proposal changes part of the
 * same files; unavailable: armory offline).
 */
export interface ApproveOutcome { id: number; title: string; ok: boolean; replacedBy?: number; reason?: 'conflict' | 'overlap' | 'unavailable' | 'error'; message?: string; changedBy?: ChangedBy[]; with?: number }

/** The reason of a failed accept from the hub's answer (CONFLICT = changed since; 503 / not reachable = offline). */
export function acceptFailure(e: { code?: string; status?: number; message?: string }): ApproveOutcome['reason'] {
  if (e?.code === 'CONFLICT') return 'conflict';
  if (e?.status === 503 || /not reachable|offline|not available/i.test(e?.message || '')) return 'unavailable';
  return 'error';
}

const refs = (ids: number[]) => ids.map(x => `#${x}`).join(', ');
/** Why one proposal was left, as one line of the result. */
export function leftLine(o: ApproveOutcome): string {
  const head = `#${o.id} ${o.title}: `;
  if (o.reason === 'conflict') {
    const ids = [...new Set((o.changedBy || []).map(c => c.id))];
    return head + (ids.length
      ? `${refs(ids)} already changed the same file after it was made - accepting #${o.id} would undo ${refs(ids)}; open it and close it as replaced if ${refs(ids)} is its newer version`
      : 'changed in the armory since it was proposed - open it and compare before accepting');
  }
  if (o.reason === 'overlap') return head + `newer proposal #${o.with} changes part of the same files - open both and decide`;
  if (o.reason === 'unavailable') return head + 'its armory is not reachable now';
  return head + `failed${o.message ? ` (${o.message})` : ''}`;
}

/** The toast after Approve all and the lines of what was left. */
export function approveAllSummary(outs: ApproveOutcome[], what = 'proposal'): { text: string; tone: 'ok' | 'info' | 'error'; left: string[] } {
  const ok = outs.filter(o => o.ok && !o.replacedBy).length;
  const replaced = outs.filter(o => o.ok && o.replacedBy).length;
  const left = outs.filter(o => !o.ok).map(leftLine);
  if (!outs.length) return { text: `No open ${what}s.`, tone: 'info', left };
  const text = `${plural(ok, what)} approved${replaced ? `, ${replaced} closed as replaced by a newer one` : ''}${left.length ? `, ${left.length} left for you` : ''}`;
  return { text, tone: left.length ? (ok || replaced ? 'info' : 'error') : 'ok', left };
}

/**
 * 0.27.2 (owner, 8.12.2026: #63 replaced #62, Approve all accepted #63 and left #62 as a conflict, accepting #62 by
 * hand then undid #63): what Approve all does with open proposals of the same files. Of proposals of one armory that
 * change the same file only the newest is accepted; an older one whose every file a newer one changes is closed as
 * replaced by the newest of them; an older one only partly covered is left for the user (overlap).
 */
export function approvePlan<T extends ProposalRow>(rows: T[]): { accept: T[]; replaced: { row: T; by: T }[]; overlap: { row: T; with: T }[] } {
  const asc = [...rows].sort((a, b) => a.id - b.id);
  const accept: T[] = [], replaced: { row: T; by: T }[] = [], overlap: { row: T; with: T }[] = [];
  for (const r of asc) {
    const mine = r.files.map(f => f.path);
    const newer = asc.filter(n => n.id > r.id && (n.armory ?? '') === (r.armory ?? '') && n.files.some(f => mine.includes(f.path)));
    if (!newer.length) { accept.push(r); continue; }
    const theirs = new Set(newer.flatMap(n => n.files.map(f => f.path)));
    const newest = newer[newer.length - 1];
    if (mine.every(x => theirs.has(x))) replaced.push({ row: r, by: newest }); else overlap.push({ row: r, with: newest });
  }
  return { accept, replaced, overlap };
}

/** Newer open proposals of the same armory and files (the list marks the older one: "newer: #63"). */
export function newerOf<T extends ProposalRow>(row: T, rows: T[]): T[] {
  const mine = row.files.map(f => f.path);
  return rows.filter(n => n.id > row.id && n.status === 'open' && (n.armory ?? '') === (row.armory ?? '') && n.files.some(f => mine.includes(f.path)));
}

/** 0.27.1: routines awaiting approval first (the order of `list` kept inside each group). */
export function awaitingFirst<T extends Pick<RoutineView, 'approval'>>(list: T[]): { awaiting: T[]; rest: T[] } {
  return { awaiting: list.filter(r => !!r.approval), rest: list.filter(r => !r.approval) };
}

/** One line per routine in the Approve all dialog: name, machine and what the dispatcher changed. */
export function routineApprovalLine(r: Pick<RoutineView, 'name' | 'approval' | 'session'>): string {
  const f = r.approval?.fields || [];
  return `${r.name}${r.session?.machine ? ` on ${r.session.machine}` : ''}${f.length ? `: ${f.join(', ')}` : ''}${r.approval?.changedBy ? ` (changed by ${r.approval.changedBy})` : ''}`;
}
