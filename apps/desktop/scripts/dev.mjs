#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import electron from 'electron';
import { createServer } from 'vite';

const desktopDir = fileURLToPath(new URL('..', import.meta.url));
const DEV_RELAUNCH_EXIT_CODE = 75;

function run(cmd, args, extraEnv) {
  return new Promise((resolvePromise, reject) => {
    const env = { ...process.env, ...extraEnv };
    const child =
      process.platform === 'win32'
        ? spawn(`${cmd} ${args.join(' ')}`, { cwd: desktopDir, stdio: 'inherit', shell: true, env })
        : spawn(cmd, args, { cwd: desktopDir, stdio: 'inherit', env });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

const server = await createServer({
  configFile: fileURLToPath(new URL('../vite.renderer.config.ts', import.meta.url)),
});
await server.listen();
const address = server.httpServer?.address();
const port =
  typeof address === 'object' && address !== null ? address.port : server.config.server.port;
const devUrl = `http://127.0.0.1:${port}/`;
process.stdout.write(`[dev] renderer dev server: ${devUrl}\n`);

let stopping = false;
let shuttingDown = false;
let activeElectronChild = null;

async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await server.close();
  } catch {}
  process.exit(code);
}

try {
  await run('pnpm', ['exec', 'tsdown'], { KIMI_DESKTOP_DEV: '1' });
} catch (error) {
  process.stderr.write(`[dev] tsdown build failed: ${String(error)}\n`);
  await shutdown(1);
}

const extraArgs = process.argv.slice(2);
if (extraArgs[0] === '--') extraArgs.shift();
const electronArgs = [...extraArgs, '.'];

function launchElectron() {
  const child = spawn(electron, electronArgs, {
    cwd: desktopDir,
    stdio: 'inherit',
    env: {
      ...process.env,
      KIMI_RENDERER_DEV_URL: devUrl,
      KIMI_DESKTOP_DEV_SUPERVISOR: '1',
    },
  });
  activeElectronChild = child;
  child.on('exit', (code) => {
    if (!stopping && code === DEV_RELAUNCH_EXIT_CODE) {
      process.stdout.write('[dev] relaunching Electron...\n');
      launchElectron();
      return;
    }
    void shutdown(code ?? 0);
  });
}

launchElectron();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopping = true;
    if (activeElectronChild === null || activeElectronChild.exitCode !== null) {
      void shutdown(0);
      return;
    }
    activeElectronChild.kill(signal);
  });
}
