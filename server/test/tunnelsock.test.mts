// 0.18.5: a machine behind an ssh tunnel (local socket made by `ssh -R`) comes back with a new socket file - the hub
// switches to it at once instead of waiting for two missed pings (old connection) or the reconnect backoff (offline).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { FakeAgent } from './fakeagent.mjs';
import { AgentConnection } from '../src/agentconn.mjs';

const until = async (f: () => boolean, ms = 3000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 20)); } return Date.now() - t0; };

test('a replaced socket drops the stalled connection at once; a new socket while offline is tried at once', async () => {
  const a = new FakeAgent('mac-a');
  await a.start();
  // long ping and backoff: whatever happens fast below comes from the socket watch
  const c = new AgentConnection({ name: 'mac', type: 'local', socket: a.sock }, { pingMs: 15000, pingTimeoutMs: 10000, reconnectMinMs: 8000, reconnectMaxMs: 15000 });
  c.start();
  try {
    await until(() => c.status === 'online');
    assert.equal(c.info.name, 'mac-a');
    // the old ssh session stalls (network gone) and the tunnel comes back from a new network with a new socket
    a.delayMs = 600_000;
    rmSync(a.sock);
    const b = new FakeAgent('mac-b');
    b.sock = a.sock;
    await b.start();
    const ms = await until(() => c.status === 'online' && c.info?.name === 'mac-b', 3000);
    assert.ok(ms < 2000, `switched after ${ms} ms`);
    // the tunnel goes down (socket removed), the hub goes offline at once, and the backoff (8 s) is not waited for
    await b.stop();
    rmSync(b.sock, { force: true });
    await until(() => c.status === 'offline', 2000);
    await new Promise(r => setTimeout(r, 300));
    const d = new FakeAgent('mac-d');
    d.sock = a.sock;
    await d.start();
    const ms2 = await until(() => c.status === 'online' && c.info?.name === 'mac-d', 3000);
    assert.ok(ms2 < 2000, `back after ${ms2} ms`);
    await d.stop();
  } finally {
    c.stop();
    await a.stop();
  }
});
