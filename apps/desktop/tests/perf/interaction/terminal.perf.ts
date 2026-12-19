import { join } from 'node:path';

import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import {
  childProcessTree, kimiCliEnv, kimiServiceStubs, NETWORK_GUARD_PRELOAD, networkGuardEnv,
  readNetworkViolations, stopLeftoverProcesses, TIMEOUTS, until,
} from '@moonshot-ai/testkit/fixtures';
import { FAKE_PROVIDER_DEFAULTS, held, paced, say } from '@moonshot-ai/testkit/model';
import { spawn } from 'node-pty-for-tests';
import { expect, it } from 'vitest';

import { withSession, type Session } from './fixture';
import { paired } from './paired';

async function terminal(entry: string, { home, model }: Session) {
  const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;
  const log = join(home.root, 'pty-network.log');
  const screen = new VirtualTerminal(120, 40);
  const name = 'xterm-256color';
  const started = performance.now();
  const child = spawn(process.execPath, ['--import', NETWORK_GUARD_PRELOAD.href, entry], {
    name, cols: screen.columns, rows: screen.rows, cwd: home.workspace,
    env: {
      ...kimiCliEnv(home, { TERM: name, TERM_PROGRAM: undefined, TMUX: undefined, KIMI_CODE_PERSISTENCE_MINIDB_READMODEL: undefined }),
      ...networkGuardEnv(log, [...kimiServiceStubs(), { method: 'GET', url: 'https://models.dev/api.json', status: 404 }]),
    },
  });
  let exited = false;
  let bytes = 0;
  let frames = 0;
  const closed = new Promise<number>(resolve => child.onExit(event => {
    exited = true;
    resolve(event.exitCode);
  }));
  screen.onReply(reply => { if (!exited) child.write(reply); });
  child.onData(text => {
    bytes += Buffer.byteLength(text);
    frames++;
    screen.write(text);
  });
  async function visible(text: string, editor = false) {
    await until(`terminal shows ${text}`, async () => {
      const lines = await screen.flushAndGetViewport();
      return lines.some(line => line.includes(editor ? `> ${text}` : text));
    }, { timeoutMs: TIMEOUTS.server, intervalMs: 5 });
    return performance.now();
  }
  try {
    await visible(FAKE_PROVIDER_DEFAULTS.modelName);
    const prompt = 'Review the patch';
    child.write(paste(prompt));
    const ready = await visible(prompt, true) - started;
    const chunks = ['Beginning review.', ...Array.from({ length: 64 }, (_, i) => ` Section ${i} is ready.`), ' Review complete.'];
    model.script(paced(45, say(chunks)), held('stop', say(['Reviewing notes.', 'Discard this.']), 1), say('Ready to continue.'));
    const enter = performance.now();
    child.write('\r');
    const first = await visible(chunks[0]!) - enter;
    const delays: number[] = [];
    let draft = '';
    for (const key of 'new draft') {
      const start = performance.now();
      child.write(key);
      draft += key;
      delays.push(await visible(draft, true) - start);
    }
    expect(model.requests('main')[0]?.state).toBe('streaming');
    await visible('Review complete.');
    await until('the streamed answer to finish', () => model.requests('main')[0]?.state === 'finished');
    child.write('\r');
    const pending = await model.hold('stop').reached();
    expect(pending.userTextsSinceReply.at(-1)).toBe(draft);
    await visible('Reviewing notes.');
    const interrupt = performance.now();
    child.write('\x1b');
    const stopped = await visible('Interrupted by user');
    await until('the cancelled model request', () => pending.state === 'aborted');
    model.hold('stop').release();
    child.write(paste('Next question'));
    await visible('Next question', true);
    child.write('\r');
    await visible('Ready to continue.');
    const requests = model.requests('main');
    expect(requests.map(r => r.state)).toEqual(['finished', 'aborted', 'finished']);
    expect(requests[2]!.userTextsSinceReply.at(-1)).toBe('Next question');
    return {
      durations: { ready, first, feedback: Math.max(...delays), stop: stopped - interrupt, resume: requests[2]!.receivedAt - stopped },
      details: { bytes, frames, delays },
    };
  } finally {

    model.releaseHeld();
    if (!exited) {
      const tree = await childProcessTree(child.pid);
      try {
        child.write('\x03');
        child.write(paste('/exit') + '\r');
        const timeout = setTimeout(() => { if (!exited) child.kill(); }, TIMEOUTS.wait);
        try { expect(await closed).toBe(0); } finally { clearTimeout(timeout); }
      } finally {
        expect(await stopLeftoverProcesses(tree)).toBeUndefined();
      }
    }
    expect(await readNetworkViolations(log)).toEqual([]);
  }
}

it('echoes input during TUI output and accepts a new prompt after Escape', async () => {
  await paired('terminal', {
    ready: { extraMs: 350, ratio: 1.3 },
    first: { extraMs: 250, ratio: 1.5 },
    feedback: { extraMs: 150, ratio: 1.5 },
    stop: { extraMs: 250, ratio: 1.5 },
    resume: { extraMs: 250, ratio: 1.5 },
  }, entry => withSession(entry, session => terminal(entry, session)));
});
