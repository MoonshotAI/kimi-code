import { spawn, spawnSync } from 'node:child_process';

function run(label, source, act) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', source], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    child.once('exit', (code, signal) => {
      console.log(`exit-codes ${label}: code=${code} signal=${signal}`);
      resolve();
    });
    child.stdout.once('data', () => act?.(child));
  });
}

const idle = "console.log('up'); setInterval(() => {}, 1000)";
await run('taskkill /T /F', idle, (child) => spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }));
await run('child.kill()', idle, (child) => child.kill());
await run('child.kill(SIGKILL)', idle, (child) => child.kill('SIGKILL'));
await run('uncaught exception', "console.log('up'); setTimeout(() => { throw new Error('boom'); }, 50)");
await run('process.abort()', "console.log('up'); setTimeout(() => process.abort(), 50)");
await run('process.exit(7)', "console.log('up'); setTimeout(() => process.exit(7), 50)");
