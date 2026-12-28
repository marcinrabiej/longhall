// Made-up requests and terminal dialogs that exist only in one test browser (0.16.10). Tests must not put anything into
// the user's "Waiting for you": a real permission request, question, plan or terminal dialog of a test session shows
// on every panel and phone of the user (6.11.2026: the user answered a test question twice). So the panel under test
// gets them through its own live connection: the hub's messages are passed on with the made-up items added to the
// machine (permissions) or to a session (dialog, expired request, any field), and the answers the panel sends
// (permission respond, dialog keys, Antigravity decision) are caught here and never reach the hub. An answered item
// goes away, like a real one.
// Usage: const live = await fakeLive(page) BEFORE the page loads (a hash navigation keeps the old connection - reload);
// live.addPermission(machine, fakeRequest({...})); live.patchSession(machine, sid, { dialog: fakeDialog({...}) });
// live.answers holds what the panel sent.
import type { Page } from '@playwright/test';

export type Caught = { kind: 'respond' | 'dialog' | 'agy'; id: string; machine: string; sessionId?: string; body: any };

export interface FakeLive {
  answers: Caught[];
  addPermission(machine: string, req: any): void;
  removePermission(id: string): void;
  /** fields merged into the session node (null removes the patch) */
  patchSession(machine: string, sessionId: string, patch: Record<string, any> | null): void;
  /** 0.16.11: a made-up directory with made-up sessions in the machine's tree (see fakeSession) */
  addDir(machine: string, dir: any): void;
  /** a server message sent to the page as if it came from the hub (e.g. { type: 'notify', notice }) */
  emit(msg: any): void;
  /** set: when false, a caught answer does not remove the item (to check repeated answers) */
  removeOnAnswer: boolean;
}

let seq = 0;
/** A permission / question / plan request in the hub's shape (id: 16 hex chars, like the agent's). */
export function fakeRequest(o: { sessionId: string; toolName: string; toolInput: any; cwd?: string; suggestions?: any[] | null; lead?: string | null; event?: string; minutes?: number }) {
  const id = `e2e${Date.now().toString(16).slice(-9)}${(seq++).toString(16).padStart(4, '0')}`.slice(0, 16);
  return {
    id, sessionId: o.sessionId, event: o.event || 'PermissionRequest', toolName: o.toolName, toolInput: o.toolInput, suggestions: o.suggestions ?? null,
    permissionMode: 'default', cwd: o.cwd ?? null, lead: o.lead ?? null,
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + (o.minutes ?? 60) * 60_000).toISOString(),
  };
}

export const askInput = (question: string, labels: string[], multiSelect = false, header = 'Test') =>
  ({ questions: [{ question, header, multiSelect, options: labels.map(l => ({ label: l, description: `Option ${l}` })) }] });

/** A terminal dialog as the agent reads it from the screen. */
export function fakeDialog(o: { kind?: string; question: string; text?: string; options: string[]; footer?: string }) {
  const id = `e2e${(seq++).toString(16).padStart(9, '0')}`;
  return {
    kind: o.kind || 'permission', id, baseId: id, question: o.question, text: o.text || o.question, footer: o.footer ?? 'Esc to cancel',
    options: o.options.map((label, i) => ({ key: String(i + 1), label, selected: i === 0 })),
  };
}

export async function fakeLive(page: Page): Promise<FakeLive> {
  const perms = new Map<string, any[]>(); // machine -> requests
  const patches = new Map<string, Record<string, any>>(); // machine \0 sessionId -> fields
  const dirs = new Map<string, any[]>(); // machine -> made-up directory nodes
  const real = new Map<string, any>(); // machine name -> last machine node from the hub (untouched)
  let toPage: ((m: string) => void) | null = null;

  const dress = (m: any) => {
    const x = JSON.parse(JSON.stringify(m));
    const extra = dirs.get(x.name) || [];
    if (extra.length) x.dirs = [...(x.dirs || []).filter((d: any) => !extra.some(e => e.path === d.path)), ...JSON.parse(JSON.stringify(extra))];
    const add = perms.get(x.name) || [];
    if (add.length) x.permissions = [...(x.permissions || []).filter((p: any) => !add.some(a => a.id === p.id)), ...add];
    for (const d of x.dirs || []) for (const s of d.sessions || []) {
      const p = patches.get(`${x.name}\0${s.sessionId}`);
      if (p) Object.assign(s, p);
      const n = add.filter(r => r.sessionId === s.sessionId).length;
      if (n) { s.pending = (s.pending || 0) + n; s.state = 'permission'; }
    }
    return x;
  };
  const push = (machine: string) => { const m = real.get(machine); if (m && toPage) toPage(JSON.stringify({ type: 'machine', machine: dress(m) })); };

  await page.routeWebSocket(/\/api\/ws/, ws => {
    const server = ws.connectToServer();
    // the panel's opt-in to machine deltas stays here: the hub sends full machine frames, which this proxy dresses
    ws.onMessage(m => { if (/^\{"type":"deltas"\}$/.test(String(m))) return; server.send(m); });
    toPage = m => ws.send(m);
    server.onMessage(raw => {
      let m: any;
      try { m = JSON.parse(String(raw)); } catch { ws.send(raw); return; }
      if (m.type === 'hello' && Array.isArray(m.tree)) { for (const x of m.tree) real.set(x.name, x); m.tree = m.tree.map(dress); }
      else if (m.type === 'machine' && m.machine) { real.set(m.machine.name, m.machine); m.machine = dress(m.machine); }
      ws.send(JSON.stringify(m));
    });
  });

  const live: FakeLive = {
    answers: [],
    removeOnAnswer: true,
    addDir(machine, dir) { dirs.set(machine, [...(dirs.get(machine) || []).filter(d => d.path !== dir.path), dir]); push(machine); },
    addPermission(machine, req) { perms.set(machine, [...(perms.get(machine) || []), req]); push(machine); },
    removePermission(id) { for (const [m, xs] of perms) if (xs.some(r => r.id === id)) { perms.set(m, xs.filter(r => r.id !== id)); push(m); } },
    patchSession(machine, sessionId, patch) { const k = `${machine}\0${sessionId}`; if (patch) patches.set(k, { ...(patches.get(k) || {}), ...patch }); else patches.delete(k); push(machine); },
    emit(msg) { toPage?.(JSON.stringify(msg)); },
  };

  // the panel's answers: caught, never sent to the hub (also for ids that are not made up - nothing here answers a real request)
  await page.route(/\/api\/machines\/([^/]+)\/permissions\/([^/]+)\/respond$/, async route => {
    const [, m, id] = /\/api\/machines\/([^/]+)\/permissions\/([^/]+)\/respond$/.exec(new URL(route.request().url()).pathname)!;
    live.answers.push({ kind: 'respond', id: decodeURIComponent(id), machine: decodeURIComponent(m), body: route.request().postDataJSON() });
    await route.fulfill({ json: { ok: true } });
    if (live.removeOnAnswer) live.removePermission(decodeURIComponent(id));
  });
  await page.route(/\/api\/machines\/([^/]+)\/sessions\/([^/]+)\/(dialog|agy-decision)$/, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const [, m, sid, what] = /\/api\/machines\/([^/]+)\/sessions\/([^/]+)\/(dialog|agy-decision)$/.exec(new URL(route.request().url()).pathname)!;
    const machine = decodeURIComponent(m), sessionId = decodeURIComponent(sid);
    const body = route.request().postDataJSON();
    live.answers.push({ kind: what === 'dialog' ? 'dialog' : 'agy', id: body?.dialogId, machine, sessionId, body });
    await route.fulfill({ json: { ok: true, closed: true, label: String(body?.key ?? (body?.keys || []).join(' ')) } });
    if (live.removeOnAnswer) live.patchSession(machine, sessionId, { dialog: null, expiredRequest: null });
  });
  return live;
}

/** A session node for addDir (the fields the tree and the session row read). */
export function fakeSession(o: { name: string; cwd: string; state?: string; minutesAgo?: number; id?: string }) {
  const at = new Date(Date.now() - (o.minutesAgo ?? 1) * 60_000).toISOString();
  const id = o.id || `e2e00000-0000-4000-8000-${(seq++).toString(16).padStart(12, '0')}`;
  return {
    sessionId: id, tool: 'claude', name: o.name, cwd: o.cwd, kind: 'interactive', managed: true, adopted: false, writable: false,
    tmux: null, pid: o.state === 'ended' ? null : 99999, state: o.state || 'idle', stateSource: 'hook', model: 'claude-haiku-5-5', configuredModel: 'haiku',
    effort: 'low', permissionMode: 'default', lastActivity: at, eventAt: at, pending: 0, dialog: null, draft: null, recipe: null,
  };
}
