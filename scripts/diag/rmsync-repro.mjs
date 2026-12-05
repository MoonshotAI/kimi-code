import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const nodeExe = process.argv[2] ?? process.execPath;
const version = spawnSync(nodeExe, ['-v'], { encoding: 'utf8' }).stdout.trim();
const acp = spawnSync('cmd', ['/c', 'chcp'], { encoding: 'utf8' }).stdout.trim();

for (const prefix of ['rmsync-ascii-', 'rmsync 测-']) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  writeFileSync(join(dir, 'file.txt'), 'x');
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { cwd: dir, stdio: 'ignore' });
  await new Promise((resolve) => {
    setTimeout(resolve, 1000);
  });
  const source = `try { require('node:fs').rmSync(${JSON.stringify(dir)}, { recursive: true, force: true }); console.log('removed'); } catch (error) { console.log('threw', error.code, error.message); }`;
  const result = spawnSync(nodeExe, ['-e', source], { encoding: 'utf8' });
  const status = result.status === null ? 'null' : `${result.status} (0x${(result.status >>> 0).toString(16)})`;
  console.log(`DIAG rmsync node=${version} ${acp} prefix=${JSON.stringify(prefix)} status=${status} stdout=${JSON.stringify(result.stdout)} stderr=${JSON.stringify(result.stderr.slice(-400))}`);
  holder.kill();
  await new Promise((resolve) => {
    holder.on('exit', resolve);
  });
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
