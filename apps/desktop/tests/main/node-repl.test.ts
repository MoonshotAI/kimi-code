import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { NodeReplProcess, formatNodeReplResult, type NodeReplProcessOptions } from '../../src/engine/node-repl/node-repl';

const workerPath = fileURLToPath(new URL('../../src/engine/node-repl/node-repl-worker.ts', import.meta.url));
const repls: NodeReplProcess[] = [];
const dirs: string[] = [];

async function createRepl(browser?: NodeReplProcessOptions['browser']): Promise<{ repl: NodeReplProcess; cwd: string }> {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'desktop-node-repl-')));
  dirs.push(cwd);
  const repl = new NodeReplProcess({ cwd: () => cwd, workerPath, execPath: process.execPath, browser });
  repls.push(repl);
  return { repl, cwd };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  for (const repl of repls.splice(0)) repl.dispose();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

it('keeps state between calls and reports output, values and errors', async () => {
  const { repl, cwd } = await createRepl();
  const run = (code: string) => repl.run(code, { timeoutMs: 10_000 });
  expect(repl.pid).toBeUndefined();

  expect(await run('let x = 41; x + 1')).toMatchObject({ outcome: 'ok', value: '42', stdout: '', stderr: '' });
  expect(await run('let x = 43; x')).toMatchObject({ outcome: 'ok', value: '43' });
  expect(await run('x = 41; x')).toMatchObject({ outcome: 'ok', value: '41' });
  expect(await run('const later = await Promise.resolve(process.cwd()); later')).toMatchObject({ value: `'${cwd}'` });

  const logged = await run('console.log("hello", { a: 1 }); console.error("careful"); x * 2');
  expect(logged).toMatchObject({ outcome: 'ok', value: '82', stdout: 'hello { a: 1 }\n', stderr: 'careful\n' });
  expect(formatNodeReplResult(logged).output).toBe('stdout:\nhello { a: 1 }\n\nstderr:\ncareful\n\nresult:\n82');

  const thrown = await run('function explode() { throw new TypeError("boom"); }\nexplode()');
  expect(thrown.outcome).toBe('error');
  expect(thrown.error).toMatch(/^TypeError: boom\n\s+at explode/);
  expect(thrown.error).not.toContain('node:inspector');
  expect(formatNodeReplResult(thrown)).toMatchObject({ isError: true, output: expect.stringContaining('error:\nTypeError: boom') });

  expect(await run('({ then: (resolve) => resolve(42), data: 1 })')).toMatchObject({ outcome: 'ok', value: expect.stringContaining('data: 1') });
  expect(await run('({ then() {}, data: 2 })')).toMatchObject({ outcome: 'ok', value: expect.stringContaining('data: 2') });

  expect(await run('require("node:path").basename("/a/b.txt")')).toMatchObject({ value: "'b.txt'" });
  expect(await run('process.env.ELECTRON_RUN_AS_NODE')).toMatchObject({ value: 'undefined' });
  expect(await run('process.env.KIMI_NODE_REPL_BROWSER')).toMatchObject({ value: 'undefined' });
  expect(await run('typeof browser')).toMatchObject({ value: "'undefined'" });

  const big = await run('console.log("y".repeat(50_000)); 1');
  expect(big.stdout.length).toBeLessThan(21_000);
  expect(big.stdout).toContain('characters truncated');

  const flooded = await run('console.log("z".repeat(70_000)); console.error("critical error"); 42');
  expect(flooded).toMatchObject({ outcome: 'ok', value: '42', stderr: 'critical error\n' });
  expect(flooded.stdout).toContain('[50001 more characters truncated]');
}, 30_000);

it('stops a call that runs past its timeout and starts fresh on the next call', async () => {
  const { repl } = await createRepl();
  await repl.run('globalThis.kept = 1', { timeoutMs: 10_000 });
  const firstPid = repl.pid!;
  const spawned = await repl.run('require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }).pid', { timeoutMs: 10_000 });
  const grandchildPid = Number(spawned.value);
  expect(alive(grandchildPid)).toBe(true);

  const looped = await repl.run('while (true) {}', { timeoutMs: 500 });
  expect(looped).toMatchObject({ outcome: 'timeout', timeoutMs: 500 });
  expect(formatNodeReplResult(looped)).toMatchObject({ isError: true, output: expect.stringContaining('Timed out after 0.5s') });
  await expect.poll(() => alive(firstPid)).toBe(false);
  await expect.poll(() => alive(grandchildPid)).toBe(false);

  const next = await repl.run('typeof kept', { timeoutMs: 10_000 });
  expect(next).toMatchObject({ outcome: 'ok', value: "'undefined'", stateLost: 'the previous call timed out after 0.5s' });
  expect(repl.pid).not.toBe(firstPid);

  const controller = new AbortController();
  const pending = repl.run('await new Promise(() => {})', { timeoutMs: 10_000, signal: controller.signal });
  controller.abort();
  expect(await pending).toMatchObject({ outcome: 'cancelled' });
}, 30_000);

it('resets state on request and kills the process on dispose', async () => {
  const { repl } = await createRepl();
  await repl.run('var value = "kept"', { timeoutMs: 10_000 });
  const firstPid = repl.pid!;
  expect(await repl.reset()).toBe(true);
  await expect.poll(() => alive(firstPid)).toBe(false);
  const after = await repl.run('typeof value', { timeoutMs: 10_000 });
  expect(after).toMatchObject({ outcome: 'ok', value: "'undefined'" });
  expect(after.stateLost).toBeUndefined();

  const secondPid = repl.pid!;
  const exited = await repl.run('process.exit(3)', { timeoutMs: 10_000 });
  expect(exited).toMatchObject({ outcome: 'exited', exit: 'code 3' });
  expect(await repl.run('1 + 1', { timeoutMs: 10_000 })).toMatchObject({ value: '2' });
  expect(repl.pid).not.toBe(secondPid);

  const lastPid = repl.pid!;
  repl.dispose();
  await expect.poll(() => alive(lastPid)).toBe(false);
  expect(await repl.run('1', { timeoutMs: 10_000 })).toMatchObject({ outcome: 'exited', exit: 'disposed' });
}, 30_000);

it('drives the built-in browser through the main process and releases it on reset', async () => {
  const channels: Array<{ disposed: boolean }> = [];
  let subscribes = 0;
  const { repl } = await createRepl((post) => {
    const channel = { disposed: false };
    channels.push(channel);
    const tab = { id: 'tab-1', url: 'https://example.com/', title: 'Example' };
    return {
      handle(message) {
        const reply = (value?: unknown) => post({ type: 'browser-reply', id: message['id'], ok: true, value });
        switch (message['op']) {
          case 'open': return reply(tab);
          case 'subscribe': subscribes += 1; return reply();
          case 'navigate':
            post({ type: 'browser-event', tabId: 'tab-1', method: 'Page.loadEventFired', params: { timestamp: 7 } });
            return reply({ ...tab, url: message['url'] });
          case 'waitForLoad': return reply({ ...tab, url: 'https://example.com/next', loading: false });
          case 'send':
            if (message['method'] === 'Runtime.evaluate') return reply({ result: { type: 'string', value: 'Example Domain' } });
            return post({ type: 'browser-reply', id: message['id'], ok: false, code: 'CDP_METHOD_BLOCKED', message: `CDP method ${String(message['method'])} is blocked in the built-in browser.` });
          default: return reply();
        }
      },
      dispose() { channel.disposed = true; },
    };
  });
  const code = `
    const tab = await browser.open('https://example.com');
    await tab.on('Page.loadEventFired', () => {});
    const loaded = tab.once('Page.loadEventFired');
    await tab.navigate('https://example.com/next');
    const event = await loaded;
    await tab.waitForLoad();
    const { result } = await tab.send('Runtime.evaluate', { expression: 'document.body.innerText', returnByValue: true });
    let blocked;
    try { await tab.send('Network.getCookies'); } catch (error) { blocked = [error.code, error.message]; }
    const envFlag = process.env.KIMI_NODE_REPL_BROWSER;
    await tab.close();
    ({ text: result.value, event, blocked, url: tab.url, envFlag })`;
  const result = await repl.run(code, { timeoutMs: 10_000 });
  expect(result).toMatchObject({ outcome: 'ok' });
  expect(result.value).toContain("text: 'Example Domain'");
  expect(result.value).toContain('event: { timestamp: 7 }');
  expect(result.value).toContain("'CDP method Network.getCookies is blocked in the built-in browser.'");
  expect(result.value).toContain("url: 'https://example.com/next'");
  expect(result.value).toContain('envFlag: undefined');
  expect(subscribes).toBe(2);

  expect(channels.map((channel) => channel.disposed)).toEqual([false]);
  await repl.reset();
  expect(channels.map((channel) => channel.disposed)).toEqual([true]);

  const { repl: plain } = await createRepl();
  expect(await plain.run('typeof browser', { timeoutMs: 10_000 })).toMatchObject({ value: "'undefined'" });
}, 30_000);
