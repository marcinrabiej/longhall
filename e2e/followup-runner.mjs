import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
// Never use the production port or load the normal E2E targets/profile.
const socket = createServer();
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
const port = socket.address().port;
await new Promise(resolve => socket.close(resolve));
const child = spawn(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config=followup.config.ts', ...process.argv.slice(2)], { cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: 'inherit', env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: '0', LONGHALL_MOBILE_TEST_PORT: String(port) } });
child.on('exit', code => { process.exitCode = code ?? 1; });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
