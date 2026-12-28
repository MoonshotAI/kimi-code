import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { createTestHome, installKimiCliSession, kimiCliEnv, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { fakeModelConfig, FAKE_PROVIDER_DEFAULTS, say, startFakeModel } from '@moonshot-ai/testkit/model';
import { spawn } from 'node-pty';

const TIMEOUT_MS = 60_000;
const PAUSE_MS = 1500;
const KEYS = ['y', '\r', ' ', '\u001B[A', '\t', '\u001B[B', '1', '\n', 'n', '2', '\u001B[C'];
const EARLY_TERMINAL_STARTED = '\u001B[?2004h';
const ALT_SCREEN_ENTERED = '\u001B[?1049h';
const BRACKETED_PASTE_OFF = '\u001B[?2004l';

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function check(condition, message, app) {
  if (condition) return;
  throw new Error(`${message}\nexit: ${JSON.stringify(app.exit())}\n${app.view()}`);
}

function open(executable, home, env) {
  const screen = new VirtualTerminal(100, 30);
  const child = spawn(executable, [], {
    name: 'xterm-256color',
    cols: 100,
    rows: 30,
    cwd: home.workspace,
    env: kimiCliEnv(home, { TERM: 'xterm-256color', TMUX: undefined, TERM_PROGRAM: undefined, CI: undefined, ...env }),
  });
  let output = '';
  let exit;
  const closed = new Promise((resolve) => {
    child.onExit((status) => {
      exit = status;
      resolve(status);
    });
  });
  screen.onReply((reply) => {
    if (exit === undefined) child.write(reply);
  });
  child.onData((text) => {
    output += text;
    screen.write(text);
    if (text.includes('\u001B]11;?')) child.write('\u001B]11;rgb:1e1e/1e1e/1e1e\u0007');
  });
  const view = () => screen.getViewport().join('\n');
  const app = {
    child,
    screen,
    view,
    output: () => output,
    exit: () => exit,
    async shows(text) {
      const until = Date.now() + TIMEOUT_MS;
      while (Date.now() < until) {
        await screen.flush();
        if (view().includes(text)) return;
        check(exit === undefined, `exited before showing "${text}"`, app);
        await pause(5);
      }
      check(false, `never showed "${text}"`, app);
    },
    async waitsForOutput(text) {
      const until = Date.now() + TIMEOUT_MS;
      while (Date.now() < until) {
        if (output.includes(text)) return;
        check(exit === undefined, `exited before output contained ${JSON.stringify(text)}`, app);
        await pause(2);
      }
      check(false, `output never contained ${JSON.stringify(text)}`, app);
    },
    async ends() {
      const status = await Promise.race([closed, pause(TIMEOUT_MS)]);
      check(status !== undefined, 'did not exit', app);
      await screen.flush();
      return status;
    },
    async kill() {
      if (exit === undefined) child.kill(process.platform === 'win32' ? undefined : 'SIGKILL');
      await closed;
    },
  };
  return app;
}

function pressKeys(app) {
  let next = 0;
  const timer = setInterval(() => {
    if (app.exit() === undefined) app.child.write(KEYS[next++ % KEYS.length]);
  }, 7);
  return () => { clearInterval(timer); };
}

async function startService(policy) {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const asked = policy !== undefined && body.includes('client_upgrade_policy');
      response.writeHead(asked ? 200 : 404, { 'content-type': 'application/json' });
      response.end(asked ? JSON.stringify({ name: 'client_upgrade_policy', config: policy }) : '{}');
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
}

async function promptIgnoresEarlyKeys(app, text) {
  const stop = pressKeys(app);
  try {
    await app.shows(text);
    await pause(400);
  } finally {
    stop();
  }
  await pause(100);
  await app.screen.flush();
  check(app.exit() === undefined && app.view().includes(text), `keys pressed early answered "${text}"`, app);
  await pause(PAUSE_MS);
}


export async function runEarlyInputSmoke(executable) {
  const model = await startFakeModel({ checkRequests: false, checkMessages: false, checkPromptCache: false, checkCalls: false });
  const service = await startService();
  const forcing = await startService({ cli_min_version: '9999.0.0' });
  const ready = FAKE_PROVIDER_DEFAULTS.modelName;
  const cases = {
    async 'typed text reaches the model, in order'(home, env) {
      model.script(say('first reply'));
      const app = open(executable, home, { KIMI_CODE_BASE_URL: service.url, ...env });
      try {
        await app.shows('│ > ');
        app.child.write('你好 ');
        app.child.write('\u001B[200~one\ntwo\u001B[201~');
        app.child.write('\r');
        app.child.write('later');
        await app.shows('first reply');
        await app.shows('> later');
        const request = model.requests().at(-1);
        check(request.firstUserText.includes('你好 one\ntwo'), `the model received ${JSON.stringify(request.firstUserText)}`, app);
      } finally {
        await app.kill();
      }
    },
    async 'the window can change size while loading'(home) {
      const app = open(executable, home, { KIMI_CODE_BASE_URL: service.url });
      try {
        await app.waitsForOutput(EARLY_TERMINAL_STARTED);
        app.child.write('kept');
        app.child.resize(70, 20);
        app.screen.resize(70, 20);
        await app.shows(ready);
        await app.shows('> kept');
        await app.shows('Welcome to Kimi Code!');
        check(app.screen.getViewport().some((line) => /^ ╰─{66}╯/u.test(line)), 'the box does not fit the new size', app);
        check(app.output().indexOf('kept') > app.output().indexOf(ALT_SCREEN_ENTERED), 'typed text was echoed before the formal interface', app);
      } finally {
        await app.kill();
      }
    },
    async 'the first frame is the full interface with text typed while loading'(home, env = {}) {
      const app = open(executable, home, { KIMI_CODE_BASE_URL: service.url, ...env });
      try {
        await app.waitsForOutput(EARLY_TERMINAL_STARTED);
        app.child.write('你好');
        app.child.write('\u007F');
        app.child.write('early');
        await app.shows('Welcome to Kimi Code!');
        await app.shows(ready);
        await app.screen.flush();
        const view = app.view();
        check(view.includes('你early'), `replayed text missing from the input box\n${view}`, app);
        check(!view.includes('你好early'), 'backspace did not apply during loading', app);
        check(app.output().indexOf('你early') > app.output().indexOf(ALT_SCREEN_ENTERED), 'text echoed before the first full frame', app);
      } finally {
        await app.kill();
      }
    },
    async 'Ctrl-C clears text typed while loading'(home) {
      const app = open(executable, home, { KIMI_CODE_BASE_URL: service.url });
      try {
        await app.waitsForOutput(EARLY_TERMINAL_STARTED);
        app.child.write('discardme');
        app.child.write('\u0003');
        app.child.write('keepme');
        await app.shows('Welcome to Kimi Code!');
        await app.shows('keepme');
        check(!app.view().includes('discardme'), 'Ctrl-C did not clear earlier keys', app);
      } finally {
        await app.kill();
      }
    },
    async 'early keys do not answer the trust prompt'(home) {
      const app = open(executable, home, { KIMI_CODE_BASE_URL: service.url, KIMI_CODE_TRUST_WORKSPACE: undefined });
      try {
        await promptIgnoresEarlyKeys(app, 'Trust and continue');
        app.child.write('\u001B[A');
        app.child.write('\r');
        await app.shows(ready);
      } finally {
        await app.kill();
      }
    },
    async 'early keys do not answer the migration screen'(home) {
      await installKimiCliSession(home, { prompt: 'old prompt', answer: 'old answer' });
      const app = open(executable, home, { KIMI_CODE_BASE_URL: service.url });
      try {
        await promptIgnoresEarlyKeys(app, 'Migrate this data to kimi-code?');
      } finally {
        await app.kill();
      }
    },
    async 'early keys do not answer the required upgrade'(home) {
      const app = open(executable, home, { KIMI_CODE_BASE_URL: forcing.url });
      try {
        await promptIgnoresEarlyKeys(app, 'Kimi Code Upgrade Required');
        app.child.write('\u0003');
        check((await app.ends()).exitCode === 130, 'Ctrl-C did not leave the upgrade prompt', app);
      } finally {
        await app.kill();
      }
    },
    async 'pressing Ctrl-C twice leaves while loading'(home) {
      const app = open(executable, home, { KIMI_CODE_BASE_URL: service.url });
      try {
        await app.waitsForOutput(EARLY_TERMINAL_STARTED);
        app.child.write('\u0003');
        await pause(30);
        check(app.exit() === undefined, 'exited after a single Ctrl-C', app);
        check(!app.view().includes('Press Ctrl+C again'), 'draw a hint while still loading', app);
        app.child.write('\u0003');
        check((await app.ends()).exitCode === 0, 'Ctrl-C did not exit normally', app);
        check(app.output().includes(BRACKETED_PASTE_OFF), `${JSON.stringify(BRACKETED_PASTE_OFF)} was not sent`, app);
        check(!app.output().includes(ALT_SCREEN_ENTERED), 'entered the alternate screen while loading', app);
      } finally {
        await app.kill();
      }
    },
    async 'a failed start prints its error on the normal screen'(home) {
      await writeFile(join(home.dataDir, 'config.toml'), 'default_model = [broken');
      const app = open(executable, home, { KIMI_CODE_BASE_URL: service.url });
      try {
        await Promise.race([app.shows('config.toml'), app.ends()]);
        await app.screen.flush();
        check(app.output().includes('config.toml'), 'the error was not shown', app);
        if (app.exit() !== undefined) check(app.output().includes(BRACKETED_PASTE_OFF), 'bracketed paste was not disabled', app);
      } finally {
        await app.kill();
      }
    },
  };
  if (process.platform !== 'win32') {
    cases['SIGTERM while loading gives the terminal back'] = async (home) => {
      const app = open(executable, home, { KIMI_CODE_BASE_URL: service.url });
      try {
        await app.waitsForOutput(EARLY_TERMINAL_STARTED);
        app.child.kill('SIGTERM');
        check((await app.ends()).exitCode === 143, 'SIGTERM did not end the program', app);
        check(app.output().includes(BRACKETED_PASTE_OFF), `${JSON.stringify(BRACKETED_PASTE_OFF)} was not sent`, app);
        check(!app.output().includes(ALT_SCREEN_ENTERED), 'entered the alternate screen while loading', app);
      } finally {
        await app.kill();
      }
    };
  }
  const typed = 'typed text reaches the model, in order';
  const firstFrame = 'the first frame is the full interface with text typed while loading';
  cases[`${typed}, with the new fullscreen renderer`] = (home) => cases[typed](home, { KIMI_CODE_EXPERIMENTAL_TUI_DOM: '1' });
  cases[`${firstFrame}, with the new fullscreen renderer`] = (home) => cases[firstFrame](home, { KIMI_CODE_EXPERIMENTAL_TUI_DOM: '1' });
  const failures = [];
  try {
    for (const [name, run] of Object.entries(cases)) {
      const home = await createTestHome('early-input');
      try {
        await writeKimiConfig(home.dataDir, fakeModelConfig(model));
        await run(home);
        console.log(`early input: ${name}`);
      } catch (error) {
        failures.push(`${name}: ${error.message}`);
      } finally {
        await home.remove();
      }
    }
  } finally {
    await Promise.all([model.close(), service.close(), forcing.close()]);
  }
  if (failures.length > 0) throw new Error(`Early input smoke failed.\n${failures.join('\n\n')}`);
}
