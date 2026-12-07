// Entry point: `agent.mjs serve` (daemon), `agent.mjs connect` (stdin/stdout <-> socket bridge for the server over SSH),
// any other command = the `longhall` CLI.
import { connect } from 'node:net';
import { sockPath } from './paths.mjs';
import { serve } from './server.mjs';
import { cli } from './cli.mjs';
import { runCodexRuntime } from './codex/runtime.mjs';

async function bridge() {
  const s = connect(sockPath());
  s.on('error', (e: any) => { process.stderr.write(`longhall connect: ${e.code || e.message}\n`); process.exit(1); });
  s.on('connect', () => {
    process.stdin.pipe(s);
    s.pipe(process.stdout);
  });
  s.on('close', () => process.exit(0));
  process.stdin.on('end', () => s.end());
}

const cmd = process.argv[2];
if (cmd === 'serve') {
  serve().catch(e => { process.stderr.write(`longhall-agent: ${e.message}\n`); process.exit(1); });
} else if (cmd === 'codex-runtime') {
  runCodexRuntime(process.argv[3]).catch(e => { console.error(e.message); process.exit(1); });
} else if (cmd === 'connect') {
  bridge();
} else {
  cli(process.argv.slice(2)).then(code => process.exit(code), e => { console.error(`error: ${e.message}`); process.exit(1); });
}
