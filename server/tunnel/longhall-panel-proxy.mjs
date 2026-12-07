// Local panel port of the tunnel (0.18.5): listens on 127.0.0.1:<LONGHALL_LOCAL_PORT> and passes every connection
// through to the ssh -L forward (127.0.0.1:<LONGHALL_LOCAL_SSH_PORT> -> the hub's panel). When the forward is down it
// answers by itself instead of "connection refused", so the panel (and a page reload) can say what is wrong and since when:
//   - nothing listens on the forward port (ssh is reconnecting): 503 + X-Longhall-Tunnel: down + the tunnel state
//   - the forward is up but closes without a byte (the hub's panel port refuses: the server is restarting): 502 + X-Longhall-Tunnel: up
// A navigation gets a small HTML page that reloads itself; anything else gets JSON. POST /__longhall/tunnel/retry asks the
// tunnel script (SIGUSR1) to try again at once; it is answered only while the forward is down.
// No dependencies. Usage: node longhall-panel-proxy.mjs <listen-port> <forward-port> <state-file> [<tunnel-pid>]
import { createServer, connect } from 'node:net';
import { readFileSync } from 'node:fs';

const [listenPort, fwdPort, stateFile, tunnelPid] = process.argv.slice(2);
if (!listenPort || !fwdPort || !stateFile) { console.error('usage: longhall-panel-proxy.mjs <listen-port> <forward-port> <state-file> [<tunnel-pid>]'); process.exit(2); }
const HEAD_WAIT_MS = 3000;
const stamp = () => new Date().toLocaleString('sv').replace(' ', 'T');

function readState(upstream) {
  let st;
  try { st = JSON.parse(readFileSync(stateFile, 'utf8')); } catch { st = { state: 'unknown' }; }
  // the forward is gone but the script has not noticed yet (it looks twice a second): the connection just ended
  if (upstream === 'refused' && st.state === 'up') st = { ...st, state: 'connecting', since: new Date().toISOString(), detail: 'The tunnel connection just ended; reconnecting.' };
  return st;
}

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function page(upstream, st) {
  const title = upstream === 'closed' ? 'The Longhall hub server is not answering' : 'The tunnel to the Longhall hub is down';
  const since = st.since ? new Date(st.since).toLocaleTimeString() : '';
  const lines = upstream === 'closed'
    ? ['The tunnel is up, but the hub\'s panel port refused the connection (the server is probably restarting).']
    : [st.detail || 'The tunnel is reconnecting.', st.error ? `Last error: ${st.error}` : ''];
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="3"><title>Longhall - reconnecting</title>
<style>body{font:15px/1.5 -apple-system,system-ui,sans-serif;max-width:560px;margin:14vh auto;padding:0 16px;color:#222;background:#fafaf7}
@media (prefers-color-scheme:dark){body{color:#ddd;background:#1b1b19}} h1{font-size:19px} .m{color:#888;font-size:13px}</style></head>
<body data-longhall-tunnel="${esc(upstream === 'closed' ? 'up' : 'down')}"><h1>${esc(title)}</h1>${lines.filter(Boolean).map(l => `<p>${esc(l)}</p>`).join('')}
${since ? `<p class="m">Since ${esc(since)}. ` : '<p class="m">'}This page reloads itself every 3 s and opens the panel once the hub answers.</p></body></html>`;
}

/** Answers a request the forward could not take. `head` = what the client sent so far (the request line and headers). */
function answer(client, head, upstream) {
  const text = head.toString('latin1');
  const [reqLine = ''] = text.split('\r\n');
  const [method = 'GET', path = '/'] = reqLine.split(' ');
  const st = readState(upstream);
  let status = upstream === 'closed' ? 502 : 503;
  let body, type;
  if (method === 'POST' && path.startsWith('/__longhall/tunnel/retry')) {
    let kicked = false;
    if (upstream !== 'closed' && tunnelPid) { try { process.kill(Number(tunnelPid), 'SIGUSR1'); kicked = true; } catch { /* the script is gone */ } }
    status = 202; type = 'application/json'; body = JSON.stringify({ ok: kicked });
  } else if (method === 'GET' && /\r\naccept:[^\r]*text\/html/i.test(text) && !/\r\nupgrade:/i.test(text)) {
    type = 'text/html; charset=utf-8'; body = page(upstream, st);
  } else {
    type = 'application/json'; body = JSON.stringify({ ok: false, upstream, tunnel: st });
  }
  const buf = Buffer.from(body);
  const hdr = Buffer.from(`HTTP/1.1 ${status} ${status === 502 ? 'Bad Gateway' : status === 202 ? 'Accepted' : 'Service Unavailable'}\r\n`
    + `Content-Type: ${type}\r\nContent-Length: ${buf.length}\r\nCache-Control: no-store\r\nX-Longhall-Tunnel: ${upstream === 'closed' ? 'up' : 'down'}\r\n`
    + 'Connection: close\r\n\r\n', 'latin1');
  client.end(Buffer.concat([hdr, buf]));
}

const server = createServer({ allowHalfOpen: false }, client => {
  client.on('error', () => {});
  // the first bytes the client sent (the request head), kept also after the connection is piped through
  const seen = [];
  let seenLen = 0, piped = false, gotBytes = false, done = false;
  const head = () => Buffer.concat(seen);
  const headComplete = () => head().includes('\r\n\r\n');
  client.on('data', d => { if (seenLen < 16384) { seen.push(d); seenLen += d.length; } });
  /** Waits (a little) for the whole request head, then answers by itself. */
  const fallback = upstream => {
    if (done || client.destroyed) return; done = true;
    const go = () => { if (!client.destroyed && !client.writableEnded) answer(client, head(), upstream); };
    if (headComplete()) return go();
    const t = setTimeout(go, HEAD_WAIT_MS);
    client.on('data', () => { if (headComplete()) { clearTimeout(t); go(); } });
    client.on('close', () => clearTimeout(t));
  };
  const up = connect({ host: '127.0.0.1', port: Number(fwdPort) });
  up.on('error', () => {});
  up.on('connect', () => {
    piped = true;
    for (const c of seen) up.write(c);
    client.on('data', d => { if (!done && !up.destroyed && !up.write(d)) client.pause(); });
    up.on('drain', () => client.resume());
  });
  up.on('data', d => { gotBytes = true; if (!client.destroyed && !client.write(d)) up.pause(); });
  client.on('drain', () => up.resume());
  up.on('close', () => {
    if (!piped) return fallback('refused');
    // ssh took the connection but the hub's panel port refused it: the channel closes without a byte
    if (!gotBytes && seenLen) return fallback('closed');
    if (!client.destroyed) client.end();
  });
  client.on('close', () => { if (!up.destroyed) up.destroy(); });
});
server.on('error', e => { console.error(`${stamp()} panel proxy: ${e.message}`); process.exit(1); });
server.listen(Number(listenPort), '127.0.0.1', () => console.error(`${stamp()} panel proxy: 127.0.0.1:${listenPort} -> 127.0.0.1:${fwdPort}`));
// the tunnel script started this proxy: it ends with it
if (tunnelPid) setInterval(() => { try { process.kill(Number(tunnelPid), 0); } catch { process.exit(0); } }, 5000).unref();
