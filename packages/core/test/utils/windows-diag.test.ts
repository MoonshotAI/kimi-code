import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it } from 'vitest';

import { forceReplaceFile, replaceFile } from '#/utils/fs';

const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';

function log(message: string): void {
  process.stderr.write(`DIAG ${message}\n`);
}

function codeOf(reason: unknown): string {
  return (reason as NodeJS.ErrnoException).code ?? String(reason);
}

function count(into: Record<string, number>, key: string): void {
  into[key] = (into[key] ?? 0) + 1;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

interface BashRun {
  readonly done: Promise<string>;
  exited(): boolean;
}

function startBash(cwd: string, script: string, timeoutMs: number): BashRun {
  const started = performance.now();
  const child = spawn(GIT_BASH, ['-c', script], { cwd });
  let out = '';
  let err = '';
  let exited = false;
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    out += chunk;
  });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    err += chunk;
  });
  const timer = setTimeout(() => {
    child.kill();
  }, timeoutMs);
  const done = new Promise<string>((resolve) => {
    child.on('close', (code, signal) => {
      exited = true;
      clearTimeout(timer);
      resolve(`ms=${(performance.now() - started).toFixed(0)} code=${code} signal=${signal} out=${JSON.stringify(out)} err=${JSON.stringify(err)}`);
    });
  });
  return { done, exited: () => exited };
}

describe.skipIf(process.platform !== 'win32')('DIAG Windows probes', () => {
  it('mkfifo semantics', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'diag-fifo-'));
    try {
      log(`fifo where mkfifo=${JSON.stringify(spawnSync('where', ['mkfifo'], { encoding: 'utf8' }).stdout)}`);
      log(`fifo where bash=${JSON.stringify(spawnSync('where', ['bash'], { encoding: 'utf8' }).stdout)}`);

      execFileSync('mkfifo', [join(dir, 'p1')]);
      const stat = lstatSync(join(dir, 'p1'));
      log(`fifo p1 lstat fifo=${stat.isFIFO()} file=${stat.isFile()} link=${stat.isSymbolicLink()} size=${stat.size} mode=${stat.mode.toString(8)}`);
      if (stat.isFile()) log(`fifo p1 hex=${readFileSync(join(dir, 'p1')).subarray(0, 96).toString('hex')}`);
      log(`fifo p1 ls ${await startBash(dir, 'ls -la p1; stat -c %F p1', 5_000).done}`);
      log(`fifo p1 cat-alone ${await startBash(dir, 'cat p1; echo "[exit=$?]"', 4_000).done}`);

      execFileSync('mkfifo', [join(dir, 'p2')]);
      const reader2 = startBash(dir, 'cat p2; echo "[exit=$?]"', 6_000);
      await pause(1_500);
      log(`fifo p2 exited-before-node-write=${reader2.exited()}`);
      await writeFile(join(dir, 'p2'), 'released\n');
      log(`fifo p2 after-node-write ${await reader2.done}`);

      execFileSync('mkfifo', [join(dir, 'p3')]);
      const reader3 = startBash(dir, 'cat p3; echo "[exit=$?]"', 6_000);
      await pause(1_500);
      log(`fifo p3 exited-before-bash-write=${reader3.exited()}`);
      log(`fifo p3 bash-write ${await startBash(dir, 'echo released > p3; echo "[exit=$?]"', 4_000).done}`);
      log(`fifo p3 after-bash-write ${await reader3.done}`);

      execFileSync('C:\\Program Files\\Git\\usr\\bin\\mkfifo.exe', [join(dir, 'p4')]);
      const stat4 = lstatSync(join(dir, 'p4'));
      log(`fifo p4(git mkfifo) lstat fifo=${stat4.isFIFO()} file=${stat4.isFile()} link=${stat4.isSymbolicLink()} size=${stat4.size}`);
      log(`fifo p4 cat-alone ${await startBash(dir, 'stat -c %F p4; cat p4; echo "[exit=$?]"', 4_000).done}`);

      const pipeName = `diag-gate-${process.pid}-${randomBytes(3).toString('hex')}`;
      const server = createServer((socket) => {
        setTimeout(() => {
          socket.end('released\n');
        }, 1_500);
      });
      await new Promise<void>((resolve) => {
        server.listen(`\\\\.\\pipe\\${pipeName}`, resolve);
      });
      try {
        log(`npipe cat-slash ${await startBash(dir, `cat //./pipe/${pipeName}; echo "[exit=$?]"`, 6_000).done}`);
        log(`npipe cat-backslash ${await startBash(dir, `cat '\\\\.\\pipe\\${pipeName}'; echo "[exit=$?]"`, 6_000).done}`);
      } finally {
        server.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  for (const [name, replace] of [
    ['replaceFile', replaceFile],
    ['forceReplaceFile', forceReplaceFile],
  ] as const) {
    it(`${name}: tight reader loop`, async () => {
      const dir = await mkdtemp(join(tmpdir(), 'diag-replace-'));
      try {
        const target = join(dir, 'state.json');
        await writeFile(target, '{"n":-1}');
        const readFailures: Record<string, number> = {};
        const writeFailures: Record<string, number> = {};
        const latencies: number[] = [];
        let reads = 0;
        let writing = true;
        const reader = (async () => {
          while (writing) {
            reads += 1;
            try {
              await readFile(target, 'utf8');
            } catch (error) {
              count(readFailures, codeOf(error));
            }
          }
        })();
        for (let round = 0; round < 300; round += 1) {
          const tmp = `${target}.tmp.${randomBytes(4).toString('hex')}`;
          await writeFile(tmp, `{"n":${round}}`);
          const started = performance.now();
          try {
            await replace(tmp, target);
          } catch (error) {
            count(writeFailures, codeOf(error));
            await rm(tmp, { force: true });
          }
          latencies.push(performance.now() - started);
        }
        writing = false;
        await reader;
        latencies.sort((a, b) => a - b);
        const at = (q: number) => latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))]!.toFixed(0);
        log(`replace ${name} writes=300 reads=${reads} readFailures=${JSON.stringify(readFailures)} writeFailures=${JSON.stringify(writeFailures)} p50=${at(0.5)} p90=${at(0.9)} p99=${at(0.99)} max=${at(1)}`);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }, 600_000);
  }
});
