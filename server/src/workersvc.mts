// 0.16.17: the team MCP of sessions Longhall starts ("worker" profile). Every such session gets its own service token
// with the single scope `worker`, bound to that session (machine + session UUID; moved by /clear). With it the session
// can only: list its peers (the coordinator, sessions of the same order, sessions the coordinator linked to it) with
// their state, send them a message (through the hub inbox: queued behind an open dialog, audited, signed with the
// sender), and verify a decision relay addressed to itself. It cannot start, end, restart or configure sessions, read
// histories, write to unmanaged sessions or relay decisions.
import { randomUUID } from 'node:crypto';
import { Db } from './db.mjs';
import { Hub, HttpError } from './hub.mjs';
import type { Principal } from './http.mjs';
import { InboxService, REPORT_MAX_TEXT } from './inboxsvc.mjs';

export interface PeerLink { a: string; b: string; by: string; at: string }
export interface Peer { machine: string; sessionId: string; name: string | null; state: string; orderId: string | null; role: string | null; why: 'coordinator' | 'same order' | 'linked' }

const LINKS_KEY = 'peerLinks';
const MAX_TEXT = REPORT_MAX_TEXT;
const key = (machine: string, sid: string) => `${machine}/${sid}`;

export class WorkerService {
  /** 0.18.17: told when a session reports to the coordinator (the report watch) */
  onReport: (machine: string, sessionId: string) => void = () => {};
  /** 0.26.18: limit alerts follow /clear like the token */
  alerts: { followClear(machine: string, sessions: any[]): void } | null = null;
  constructor(private db: Db, private hub: Hub, private inbox: () => InboxService) {}

  /** A new worker token, bound to the session once its id is known (`bind`); unbound tokens are refused. */
  mint(machine: string): { name: string; token: string } {
    const name = `worker-${randomUUID().slice(0, 13)}`;
    const token = this.db.createServiceToken(name, ['worker'], { machine, sessionId: 'pending' });
    return { name, token };
  }
  bind(name: string, machine: string, sessionId: string) { this.db.setServiceTokenBinding(name, { machine, sessionId }); }
  revoke(name: string) { this.db.revokeServiceToken(name); }

  /** /clear gives the conversation a new id in the same process (same MCP, same token): the binding follows. */
  followClear(machine: string, sessions: { sessionId: string; cleared?: { from?: string | null } | null }[]) {
    for (const s of sessions) {
      const from = s.cleared?.from;
      if (!from || from === s.sessionId) continue;
      for (const name of this.db.workerTokensFor(machine, from)) this.bind(name, machine, s.sessionId);
    }
    this.alerts?.followClear(machine, sessions);
    this.inbox()?.followClear(machine, sessions);
    // 0.25.5: links follow too (before, a link stayed on the old id and the peer was refused as "not a peer")
    const links = this.links();
    const next = followLinks(links, machine, sessions);
    if (next === links) return;
    this.db.kvSet(LINKS_KEY, next);
    this.hub.emit('event', { type: 'peers', links: next });
  }

  private all(): { machine: string; s: any }[] {
    return this.hub.tree().filter(m => m.status === 'online').flatMap(m => m.dirs.flatMap(d => d.sessions).map(s => ({ machine: m.name, s })));
  }

  /** The calling session (from the token binding); it must exist and run. */
  self(who: Principal): { machine: string; s: any } {
    const b = who.relayBinding;
    if (who.kind !== 'service' || !who.scopes?.includes('worker') || !b?.machine || !b.sessionId || b.sessionId === 'pending') throw new HttpError(403, 'FORBIDDEN', 'a worker token bound to a running session is required');
    const me = this.all().find(x => x.machine === b.machine && x.s.sessionId === b.sessionId);
    if (!me || me.s.state === 'ended') throw new HttpError(403, 'FORBIDDEN', 'the session of this worker token is not running');
    return me;
  }

  links(): PeerLink[] { return this.db.kvGet<PeerLink[]>(LINKS_KEY) || []; }

  peers(who: Principal): Peer[] {
    const me = this.self(who);
    return this.peersOf(me.machine, me.s);
  }

  /** 0.24.5: `withEnded` - also the peers whose session has ended (only to explain a refused send). */
  peersOf(machine: string, me: any, withEnded = false): Peer[] {
    const mine = key(machine, me.sessionId);
    const linked = new Set(this.links().flatMap(l => l.a === mine ? [l.b] : l.b === mine ? [l.a] : []));
    const out: Peer[] = [];
    for (const { machine: m, s } of this.all()) {
      if (key(m, s.sessionId) === mine || !s.managed || s.adopted || (s.state === 'ended' && !withEnded)) continue;
      const why: Peer['why'] | null = s.role === 'jarl' && s.writable !== false && this.hub.coordinatorMatches(m, s.sessionId) ? 'coordinator' : me.orderId && s.orderId === me.orderId ? 'same order' : linked.has(key(m, s.sessionId)) ? 'linked' : null;
      if (why) out.push({ machine: m, sessionId: s.sessionId, name: s.name ?? null, state: s.state, orderId: s.orderId ?? null, role: s.role ?? null, why });
    }
    return out;
  }

  async send(who: Principal, body: any) {
    const me = this.self(who);
    const machine = String(body?.machine || ''), sid = String(body?.sessionId || '');
    const text = body?.text;
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_TEXT) throw new HttpError(400, 'PARAMS', `text: nonempty, at most ${MAX_TEXT} characters`);
    const peers = this.peersOf(me.machine, me.s);
    // a prefix of the id or the exact name, like the other session tools
    const match = (p: Peer) => p.machine === machine && (p.sessionId === sid || (sid.length >= 6 && p.sessionId.startsWith(sid)) || p.name === sid);
    const target = peers.find(match);
    // 0.24.5: a linked (or same-order) session that has ended is still a peer - say that, not "not a peer"
    const ended = target ? null : this.peersOf(me.machine, me.s, true).find(p => p.state === 'ended' && match(p));
    if (ended) throw new HttpError(409, 'ENDED', `${ended.machine}/${ended.sessionId}${ended.name ? ` ("${ended.name}")` : ''} is a peer of this session (${ended.why}), but its session has ended (closed or finished), so nothing was sent. Tell the coordinator if it should be restarted.`);
    if (!target) throw new HttpError(403, 'FORBIDDEN', `${machine}/${sid} is not a peer of this session (peers: the coordinator, sessions of the same order and sessions the coordinator linked to it)`);
    // 0.18.16: the type of the message; for the coordinator it decides when it is delivered
    const kind = InboxService.kindOf(body?.kind);
    const header = `[Longhall message from session "${me.s.name || me.s.sessionId.slice(0, 8)}" (${me.machine}/${me.s.sessionId}${me.s.orderId ? `, order #${me.s.orderId}` : ''}); type: ${kind}; reply only if action or new information is needed, with team action send]`;
    const ctx = { actor: `service:${who.id}`, service: true };
    // Coordinator reports are batched; Codex accepts due batches during its turn.
    if (target.why === 'coordinator') {
      await this.hub.checkWrite(ctx, target.machine, 'sessions.send', { sessionId: target.sessionId, text: `${header}\n${text}` });
      const res = this.inbox().collect(ctx, target.machine, target.sessionId, `${header}\n${text}`, kind);
      this.onReport(me.machine, me.s.sessionId);
      return res;
    }
    const params = { text: `${header}\n${text}`, force: true, queue: true };
    if (kind === 'fyi') {
      await this.hub.checkWrite(ctx, target.machine, 'sessions.send', { ...params, sessionId: target.sessionId });
      return this.inbox().collect(ctx, target.machine, target.sessionId, params.text, kind, false);
    }
    return this.inbox().send(who, ctx, target.machine, target.sessionId, params, p => this.hub.call(ctx, target.machine, 'sessions.send', p));
  }

  /**
   * 0.29.0: a routine's post step delivers a message to a session on any machine (`session.deliver`). The same paths
   * as `team send`: the coordinator collects it with other reports, `fyi` waits for the end of the turn, anything else
   * is typed into the session or queued in its inbox. The target is a running Longhall session (full id, an id prefix
   * of 8+ characters or its exact name); the text already carries the routine's header.
   */
  async deliverFromRoutine(actor: string, machine: string, sid: string, text: string, kind0: unknown) {
    const kind = InboxService.kindOf(kind0);
    if (!this.hub.machines.has(machine)) throw new HttpError(404, 'NOT_FOUND', `no machine ${machine}`);
    if (this.hub.get(machine).conn.status !== 'online') throw new HttpError(503, 'OFFLINE', `machine ${machine} is offline`);
    const onMachine = this.all().filter(x => x.machine === machine && x.s.managed && !x.s.adopted);
    const match = (s: any) => s.sessionId === sid || (sid.length >= 8 && s.sessionId.startsWith(sid)) || s.name === sid;
    const hits = onMachine.filter(x => match(x.s));
    const live = hits.filter(x => x.s.state !== 'ended');
    if (!live.length) throw new HttpError(hits.length ? 409 : 404, hits.length ? 'ENDED' : 'NOT_FOUND', hits.length ? `${machine}/${sid}: the session has ended - nothing was sent` : `${machine}/${sid}: no running Longhall session with this id or name`);
    if (live.length > 1) throw new HttpError(409, 'AMBIGUOUS', `${machine}/${sid}: ${live.length} sessions match - use the full session id`);
    const target = live[0].s;
    const ctx = { actor, service: true };
    const who = { kind: 'service', id: actor, scopes: [] } as unknown as Principal;
    const coordinator = target.role === 'jarl' && target.writable !== false && this.hub.coordinatorMatches(machine, target.sessionId);
    const base = { sessionId: target.sessionId, target: `${machine}/${target.sessionId}`, name: target.name ?? null };
    if (coordinator || kind === 'fyi') {
      await this.hub.checkWrite(ctx, machine, 'sessions.send', { sessionId: target.sessionId, text });
      return { ...this.inbox().collect(ctx, machine, target.sessionId, text, kind, coordinator), ...base };
    }
    const res = await this.inbox().send(who, ctx, machine, target.sessionId, { text, force: true, queue: true }, p => this.hub.call(ctx, machine, 'sessions.send', p));
    return { ...res, ...base };
  }

  /** A relay addressed to the calling session only (the same verification as relay_get). */
  relay(who: Principal, id: string) {
    const me = this.self(who);
    const relay = this.db.relay(id);
    if (!relay || relay.machine !== me.machine || relay.sessionId !== me.s.sessionId) throw new HttpError(404, 'NOT_FOUND', 'no decision relay with this audit ID for this session');
    return { relay, valid: relay.delivery === 'delivered' && !relay.revokedAt };
  }

  /** The coordinator (or the panel) lets two sessions talk to each other directly. */
  link(actor: string, body: any, unlink = false) {
    const a = key(String(body?.machine || ''), String(body?.sessionId || '')), b = key(String(body?.peerMachine || ''), String(body?.peerSessionId || ''));
    const known = new Set(this.all().map(x => key(x.machine, x.s.sessionId)));
    if (!unlink) for (const k of [a, b]) if (!known.has(k)) throw new HttpError(404, 'NOT_FOUND', `no running session ${k} (use the full session id)`);
    if (a === b) throw new HttpError(400, 'PARAMS', 'a session cannot be linked to itself');
    const rest = this.links().filter(l => !((l.a === a && l.b === b) || (l.a === b && l.b === a)));
    const next = unlink ? rest : [...rest, { a, b, by: actor, at: new Date().toISOString() }];
    this.db.kvSet(LINKS_KEY, next.slice(-500));
    this.db.audit({ actor, machine: a.split('/')[0], sessionId: a.split('/').slice(1).join('/'), method: unlink ? 'peers.unlink' : 'peers.link', params: { peer: b }, ok: true });
    this.hub.emit('event', { type: 'peers', links: next });
    if (unlink) return { links: next };
    // 0.27.6: a side without the team tool can receive but never send - say so, with the way to give it one
    const noTeam = [a, b].filter(k => { const i = k.indexOf('/'); return this.hub.teamTool(k.slice(0, i), k.slice(i + 1)) === false; });
    return noTeam.length ? { links: next, noTeam, warning: `${noTeam.join(' and ')} ${noTeam.length > 1 ? 'have' : 'has'} no team tool (started outside the hub, e.g. with the local longhall CLI): the link lets ${noTeam.length > 1 ? 'them' : 'it'} receive messages, but ${noTeam.length > 1 ? 'they' : 'it'} cannot send any - not to the linked session, not to the coordinator. A restart through the hub (sessions restart, confirm=true, only with the user's consent; same conversation) gives the team tool.` } : { links: next };
  }
}

/**
 * 0.25.5: peer links ("machine/sessionId" pairs) of sessions that were cleared move to the session /clear started
 * (its cleared.from), on either side of the link; chains (A cleared to B, B to C) end on the last one. A link that
 * would join a session to itself is dropped, a duplicate keeps the first. The same array comes back when nothing moves.
 */
export function followLinks(links: PeerLink[], machine: string, sessions: { sessionId: string; cleared?: { from?: string | null } | null }[]): PeerLink[] {
  const moves = new Map<string, string>();
  for (const s of sessions) if (s.cleared?.from && s.cleared.from !== s.sessionId) moves.set(key(machine, s.cleared.from), key(machine, s.sessionId));
  if (!moves.size || !links.some(l => moves.has(l.a) || moves.has(l.b))) return links;
  const to = (k: string) => { for (let i = 0; i < 20 && moves.has(k); i++) k = moves.get(k)!; return k; };
  const out: PeerLink[] = [];
  for (const l of links) {
    const a = to(l.a), b = to(l.b);
    if (a === b || out.some(x => (x.a === a && x.b === b) || (x.a === b && x.b === a))) continue;
    out.push(a === l.a && b === l.b ? l : { ...l, a, b });
  }
  return out;
}
