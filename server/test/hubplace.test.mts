import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { HubPlacementService, moveArgs, parseCheck, validTarget, type MoveRunner } from '../src/hubplace.mjs';

function fixture(install: any | null = { mode: 'hub', service: 'auto', complete: true }) {
  const prefix = mkdtempSync(join(tmpdir(), 'longhall-place-'));
  if (install) writeFileSync(join(prefix, 'install.json'), JSON.stringify(install));
  mkdirSync(join(prefix, 'bin')); writeFileSync(join(prefix, 'bin', 'longhall'), '#!/bin/sh\n');
  mkdirSync(join(prefix, 'state'));
  const calls: { kind: string; bin: string; args: string[]; systemd?: boolean }[] = [];
  let answer: any = { ok: true, plan: { target: 'dev@server.example', blockers: [] } };
  const runner: MoveRunner = {
    run: async (bin, args) => { calls.push({ kind: 'run', bin, args }); return { code: answer.ok ? 0 : 1, stdout: `log line\n${JSON.stringify(answer)}\n`, stderr: '' }; },
    detach: (bin, args, systemd) => { calls.push({ kind: 'detach', bin, args, systemd }); },
  };
  let now = 1_000_000;
  const svc = new HubPlacementService('0.26.0', () => 'laptop', { LONGHALL_PREFIX: prefix }, runner, () => now);
  return { prefix, svc, calls, set: (a: any) => { answer = a; }, tick: (ms: number) => { now += ms; }, done: () => rmSync(prefix, { recursive: true, force: true }) };
}

test('0.26.0 hub placement: a hand-made hub explains why the panel cannot move it', () => {
  const s = new HubPlacementService('0.26.0', () => 'hub', {});
  const p = s.placement();
  assert.equal(p.movable, false);
  assert.match(p.reason!, /not set up by the Longhall installer/);
  const f = fixture({ mode: 'hub', service: 'none' });
  try { assert.match(f.svc.placement().reason!, /--service none/); } finally { f.done(); }
});

test('0.26.0 hub move from the panel: check first, then the detached move with the same target', async () => {
  const f = fixture();
  try {
    const p = f.svc.placement();
    assert.equal(p.movable, true); assert.equal(p.machine, 'laptop'); assert.equal(p.service, 'auto');
    writeFileSync(join(f.prefix, 'state', 'hub-move.log'), 'a\nb\n');
    assert.deepEqual(f.svc.placement().log, ['a', 'b']);
    assert.throws(() => f.svc.start({ target: 'dev@server.example' }), /Check the new server first/);
    await assert.rejects(f.svc.check({ target: 'dev@server.example; rm -rf /' }), /user@address/);
    await assert.rejects(f.svc.check({ target: 'dev@server.example', trustHost: 'yes' }), /fingerprint/);
    const r = await f.svc.check({ target: 'dev@server.example', sshPort: 2222, trustHost: 'SHA256:' + 'A'.repeat(43) });
    assert.equal(r.ok, true);
    assert.deepEqual(f.calls[0].args, ['hub', 'move', 'dev@server.example', '--ssh-port', '2222', '--trust-host', 'SHA256:' + 'A'.repeat(43), '--check', '--json']);
    assert.equal(f.calls[0].bin, join(f.prefix, 'bin', 'longhall'));
    assert.throws(() => f.svc.start({ target: 'other@server.example', sshPort: 2222 }), /Check the new server first/);
    f.svc.start({ target: 'dev@server.example', sshPort: 2222 });
    const d = f.calls.find(c => c.kind === 'detach')!;
    assert.deepEqual(d.args, ['hub', 'move', 'dev@server.example', '--ssh-port', '2222', '--yes']);
    assert.equal(f.svc.placement().started?.target, 'dev@server.example');
    assert.throws(() => f.svc.start({ target: 'dev@server.example', sshPort: 2222 }), /Check the new server first/, 'one start per check');
  } finally { f.done(); }
});

test('0.26.0 hub move from the panel: work by hand needs a confirmation; an old check expires; a failed check never allows a start', async () => {
  const f = fixture();
  try {
    f.set({ ok: true, plan: { blockers: [{ kind: 'armory', name: 'a', text: 'x' }] } });
    await f.svc.check({ target: 'dev@server.example' });
    assert.throws(() => f.svc.start({ target: 'dev@server.example' }), /work by hand/);
    f.svc.start({ target: 'dev@server.example', acceptManualWork: true });
    assert.ok(f.calls.at(-1)!.args.includes('--accept-manual-work'));
    f.set({ ok: true, plan: { blockers: [] } });
    await f.svc.check({ target: 'dev@server.example' });
    f.tick(16 * 60e3);
    assert.throws(() => f.svc.start({ target: 'dev@server.example' }), /less than 15 minutes/);
    f.set({ ok: false, need: 'key-login', publicKey: 'ssh-ed25519 AAAA longhall-laptop' });
    const r = await f.svc.check({ target: 'dev@server.example' });
    assert.equal(r.need, 'key-login');
    assert.throws(() => f.svc.start({ target: 'dev@server.example' }), /Check the new server first/);
  } finally { f.done(); }
});

test('0.26.0 hub move helpers: the last JSON line wins; garbage becomes a readable error; targets are plain', () => {
  assert.deepEqual(parseCheck('x\n{"ok":true}\n', '', 0), { ok: true });
  assert.match(parseCheck('', 'boom\n', 2).error, /exit 2\): boom/);
  assert.equal(validTarget('dev@server.example'), true);
  assert.equal(validTarget('dev@server example'), false);
  assert.equal(validTarget('-oProxyCommand=x@y'), false, 'cannot start with a dash');
  assert.deepEqual(moveArgs({ target: 'a@b', acceptManualWork: true }, false), ['hub', 'move', 'a@b', '--yes', '--accept-manual-work']);
});
