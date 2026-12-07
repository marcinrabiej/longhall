// Machines added in the panel: bootstrap jobs (step state polled by the panel), ssh connector registration, removal
// (unregister + optional uninstall). The panel never removes machines from server.json.
import { statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import type { Db } from './db.mjs';
import { Hub, HttpError } from './hub.mjs';
import { AddMachineInput, Bootstrapper, BootstrapJob, validateAdd } from './bootstrap.mjs';

export class MachineService {
  jobs = new Map<string, BootstrapJob>();
  constructor(private db: Db, private hub: Hub, private boot: Bootstrapper, private onlineWaitMs = 45e3) {}

  add(i: AddMachineInput, actor: string): BootstrapJob {
    const err = validateAdd(i, [...this.hub.machines.keys()]);
    if (err) throw new HttpError(400, 'PARAMS', err);
    if ([...this.jobs.values()].some(j => j.status === 'running' && j.machine === i.name)) throw new HttpError(409, 'STATE', `bootstrap of ${i.name} is already running`);
    const job: BootstrapJob = { id: randomBytes(6).toString('hex'), machine: i.name, status: 'running', steps: [], startedAt: new Date().toISOString(), finishedAt: null };
    this.jobs.set(job.id, job);
    const onStep = (s: any) => {
      const k = job.steps.findIndex(x => x.step === s.step);
      if (k >= 0) job.steps[k] = s; else job.steps.push(s);
      this.hub.emit('event', { type: 'bootstrap', job: this.view(job) });
    };
    (async () => {
      try {
        const { def } = await this.boot.install(i, onStep);
        onStep({ step: 'connect', status: 'running', message: `registering the ssh connector and connecting to agent ${def.agentPath}`, at: new Date().toISOString() });
        this.hub.addMachine(def, true);
        const t0 = Date.now();
        while (Date.now() - t0 < this.onlineWaitMs && this.hub.get(def.name).conn.status !== 'online') await new Promise(r => setTimeout(r, 500));
        const m = this.hub.get(def.name);
        if (m.conn.status !== 'online') throw new Error(`the agent does not answer through the ssh connector: ${m.conn.lastError || 'no connection'} (the machine stays registered, offline)`);
        try { await this.hub.refresh(def.name, true); } catch {}
        onStep({ step: 'connect', status: 'ok', message: `online: agent ${m.conn.info?.agentVersion}, ${m.sessions.length} sessions, Claude Code ${m.conn.info?.claudeVersion || '?'}`, at: new Date().toISOString(), detail: { info: m.conn.info } });
        job.def = def; job.status = 'ok';
        this.db.audit({ actor, machine: def.name, method: 'machines.add', params: { ...i }, ok: true, result: { prefix: def.bootstrap?.prefix, agentPath: def.agentPath } });
      } catch (e: any) {
        job.status = 'failed'; job.error = e.message; if (e.missing) job.missing = e.missing;
        this.db.audit({ actor, machine: i.name, method: 'machines.add', params: { ...i }, ok: false, error: e.message });
      } finally {
        job.finishedAt = new Date().toISOString();
        this.hub.emit('event', { type: 'bootstrap', job: this.view(job) });
      }
    })();
    return this.view(job);
  }

  view(j: BootstrapJob): BootstrapJob { return { ...j, steps: j.steps.map(s => ({ ...s })) }; }

  job(id: string): BootstrapJob {
    const j = this.jobs.get(id);
    if (!j) throw new HttpError(404, 'NOT_FOUND', `no bootstrap job ${id}`);
    return this.view(j);
  }

  /**
   * Attaches an agent that already runs on the server's machine and listens on a local unix socket (a second agent
   * instance, or a reverse-tunnel socket of another machine) as a panel machine - no ssh, no install.
   */
  attach(i: { name?: any; socket?: any }, actor: string) {
    const name = String(i?.name || '');
    if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(name)) throw new HttpError(400, 'PARAMS', 'name: 2-41 chars: a-z, 0-9, _ -');
    if (this.hub.machines.has(name)) throw new HttpError(409, 'EXISTS', `machine ${name} already exists`);
    const socket = String(i?.socket || '');
    if (!socket.startsWith('/') || socket.includes('\0')) throw new HttpError(400, 'PARAMS', 'socket: an absolute path of a unix socket on the server machine');
    let st;
    try { st = statSync(socket); } catch { throw new HttpError(404, 'NOT_FOUND', `no socket ${socket}`); }
    if (!st.isSocket()) throw new HttpError(400, 'PARAMS', `${socket} is not a unix socket`);
    this.hub.addMachine({ name, type: 'local', socket, bootstrap: { prefix: null, agentName: name, host: 'local-socket', user: '', at: new Date().toISOString() } }, true);
    this.db.audit({ actor, machine: name, method: 'machines.attach', params: { socket }, ok: true });
    return { ok: true, name, socket };
  }

  async remove(name: string, opts: { uninstall?: boolean; confirm?: boolean }, actor: string) {
    const m = this.hub.get(name);
    if (!this.hub.isPanelMachine(name)) throw new HttpError(400, 'FORBIDDEN', `machine ${name} is in the server config (server.json) - the panel removes only machines added in the panel`);
    const def = m.def;
    let uninstall: any = null;
    if (opts.uninstall && def.bootstrap?.host === 'local-socket') throw new HttpError(400, 'PARAMS', `machine ${name} was attached by socket - there is nothing Longhall installed to uninstall`);
    if (opts.uninstall && !def.bootstrap?.prefix && opts.confirm !== true) throw new HttpError(409, 'NEEDS_CONFIRM', `Uninstall removes the default agent install (~/.local/share/longhall) on ${name}. Confirmation required.`);
    // unregister first (ends the ssh connector), then uninstall the agent
    this.hub.removeMachine(name);
    if (opts.uninstall) {
      try { uninstall = await this.boot.uninstall(def); } catch (e: any) { uninstall = { ok: false, output: e.message }; }
    }
    this.db.audit({ actor, machine: name, method: 'machines.remove', params: { uninstall: !!opts.uninstall }, ok: true, result: uninstall });
    return { ok: true, name, uninstall };
  }
}
