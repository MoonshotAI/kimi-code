import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
    log(`fifo where mkfifo=${JSON.stringify(spawnSync('where', ['mkfifo'], { encoding: 'utf8' }).stdout)} sh=${JSON.stringify(spawnSync('where', ['sh'], { encoding: 'utf8' }).stdout)}`);
    for (const base of ['C:\\', tmpdir()]) {
      const dir = mkdtempSync(join(base, 'diag-fifo-'));
      try {
        const made = spawnSync('mkfifo', [join(dir, 'p1')], { encoding: 'utf8' });
        log(`fifo [${dir}] mkfifo status=${made.status} err=${JSON.stringify(made.stderr)}`);
        log(`fifo [${dir}] node readdir=${JSON.stringify(readdirSync(dir))}`);
        log(`fifo [${dir}] cmd dir=${JSON.stringify(spawnSync('cmd', ['/c', 'dir', '/a', dir], { encoding: 'utf8' }).stdout.slice(-600))}`);
        log(`fifo [${dir}] bash ls ${await startBash(dir, 'ls -la; for f in *; do stat -c "%F %n" "$f"; done', 5_000).done}`);
        log(`fifo [${dir}] cat-p1-alone ${await startBash(dir, 'cat p1; echo "[exit=$?]"', 4_000).done}`);

        const reader2 = startBash(dir, 'mkfifo p2 && cat p2; echo "[exit=$?]"', 8_000);
        await pause(2_000);
        log(`fifo [${dir}] p2 exited-before-bash-write=${reader2.exited()}`);
        log(`fifo [${dir}] p2 bash-write ${await startBash(dir, 'echo released > p2; echo "[exit=$?]"', 4_000).done}`);
        log(`fifo [${dir}] p2 after-bash-write ${await reader2.done}`);

        const reader3 = startBash(dir, 'mkfifo p3 && cat p3; echo "[exit=$?]"', 8_000);
        await pause(2_000);
        log(`fifo [${dir}] p3 exited-before-node-write=${reader3.exited()} readdir=${JSON.stringify(readdirSync(dir))}`);
        try {
          await writeFile(join(dir, 'p3'), 'released\n');
          log(`fifo [${dir}] p3 node write ok`);
        } catch (error) {
          log(`fifo [${dir}] p3 node write ${codeOf(error)}`);
        }
        log(`fifo [${dir}] p3 after-node-write ${await reader3.done}`);

        const shWrite = startBash(dir, 'mkfifo p4 && cat p4; echo "[exit=$?]"', 8_000);
        await pause(2_000);
        const viaSh = spawnSync('sh', ['-c', 'echo released > p4; echo "[exit=$?]"'], { cwd: dir, encoding: 'utf8', timeout: 4_000 });
        log(`fifo [${dir}] p4 sh-on-path-write status=${viaSh.status} out=${JSON.stringify(viaSh.stdout)} err=${JSON.stringify(viaSh.stderr)}`);
        log(`fifo [${dir}] p4 after-sh-write ${await shWrite.done}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 180_000);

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
