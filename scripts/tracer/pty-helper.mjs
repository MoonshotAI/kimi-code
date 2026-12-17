import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const requireFromE2e = createRequire(resolve(import.meta.dirname, '../../tests/e2e/package.json'));
const nodePty = requireFromE2e('node-pty');

export function stripAnsi(text) {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[(\d*)C/g, (_, n) => ' '.repeat(Math.min(Number(n || 1), 80)))
    .replace(/\x1b\[\d+(?:;\d+)?[Hf]/g, '\n')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\r/g, '');
}

export function spawnPtySession({ command, args, cwd, env, cols = 120, rows = 36 }) {
  const pty = nodePty.spawn(command, args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd,
    env,
    ...(process.platform === 'win32' ? { useConpty: true } : {}),
  });

  let rawOutput = '';
  let plainOutput = '';
  let exitCode = null;
  let exited = false;
  const dataWaiters = [];
  let resolveExit;
  const exitPromise = new Promise((res) => {
    resolveExit = res;
  });

  pty.onData((chunk) => {
    rawOutput += chunk;
    if (chunk.includes('\x1b[6n') && !exited) {
      try {
        pty.write('\x1b[1;1R');
      } catch {}
    }
    if (chunk.includes('\x1b]11;?') && !exited) {
      try {
        pty.write('\x1b]11;rgb:0000/0000/0000\x07');
      } catch {}
    }
    plainOutput = stripAnsi(rawOutput);
    for (let i = dataWaiters.length - 1; i >= 0; i--) {
      if (dataWaiters[i].check()) {
        const waiter = dataWaiters.splice(i, 1)[0];
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
    }
  });

  pty.onExit(({ exitCode: code }) => {
    exited = true;
    exitCode = code;
    for (const waiter of dataWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error(`PTY exited early (code=${code}) while waiting for: ${waiter.label}\n--- tail ---\n${plainOutput.slice(-1500)}`));
    }
    resolveExit(code);
  });

  return {
    get raw() {
      return rawOutput;
    },
    get text() {
      return plainOutput;
    },
    get exited() {
      return exited;
    },
    get exitCode() {
      return exitCode;
    },
    write(data) {
      if (!exited) pty.write(data);
    },
    async typeLine(text, delayBeforeEnterMs = 100) {
      if (!exited) pty.write(`\x1b[200~${text}\x1b[201~`);
      await sleep(delayBeforeEnterMs);
      if (!exited) pty.write('\r');
    },
    waitFor(pattern, { timeoutMs = 15_000, label = String(pattern), fromIndex = 0 } = {}) {
      const check = () => {
        const hay = plainOutput.slice(fromIndex);
        return typeof pattern === 'string' ? hay.includes(pattern) : pattern.test(hay);
      };
      if (check()) return Promise.resolve();
      if (exited) {
        return Promise.reject(
          new Error(`PTY already exited (code=${exitCode}) before matching ${label}\n--- tail ---\n${plainOutput.slice(-1500)}`),
        );
      }
      return new Promise((res, rej) => {
        const timer = setTimeout(() => {
          const idx = dataWaiters.findIndex((w) => w.timer === timer);
          if (idx >= 0) dataWaiters.splice(idx, 1);
          rej(
            new Error(
              `Timed out after ${timeoutMs}ms waiting for ${label}\n--- tail ---\n${plainOutput.slice(-1800)}`,
            ),
          );
        }, timeoutMs);
        dataWaiters.push({ check, resolve: res, reject: rej, timer, label });
      });
    },
    async exitGracefully(timeoutMs = 8_000) {
      if (exited) return exitCode;
      try {
        pty.write('\x03');
        await sleep(250);
        if (!exited) pty.write('\x03');
      } catch {}
      const raced = await Promise.race([
        exitPromise,
        sleep(timeoutMs).then(() => 'timeout'),
      ]);
      if (raced === 'timeout' && !exited) {
        try {
          pty.kill();
        } catch {}
        await Promise.race([exitPromise, sleep(2000)]);
      }
      return exitCode;
    },
    kill() {
      if (!exited) {
        try {
          pty.kill();
        } catch {}
      }
    },
    exitPromise,
  };
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
