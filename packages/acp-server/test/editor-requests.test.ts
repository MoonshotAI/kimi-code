import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import { createTestHome, nodeShellCommand, startFakeMcpHttpServer } from '@moonshot-ai/testkit/fixtures';
import { agent, bash, held, say, write } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, useNetworkGuard, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base, vi } from 'vitest';

import { createTestClient } from './_helpers/acpClient';
import { editorFixtures, type EditorFixtures, type EditorOptions } from './_helpers/editor';

useNetworkGuard();

const test = base.extend<HomeFixtures & ModelFixtures & EditorFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  ...editorFixtures(),
});

const INVALID_PARAMS = '"code":-32602';
const UNKNOWN_SESSION = ['"code":-32002', 'Unknown sessionId: gone', '"data":{"sessionId":"gone"}'];
const AUTH_REQUIRED = '"code":-32000';

test('refuses a session, mode or option it does not know and keeps the open session usable', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  const sessionId = session.id;
  const cwd = testHome.workspace;
  for (const [method, params, answer] of [
    ['session/set_mode', { sessionId: 'gone', modeId: 'plan' }, UNKNOWN_SESSION],
    ['session/set_config_option', { sessionId: 'gone', configId: 'mode', value: 'plan' }, UNKNOWN_SESSION],
    ['session/set_model', { sessionId: 'gone', modelId: 'any' }, UNKNOWN_SESSION],
    ['session/prompt', { sessionId: 'gone', prompt: [] }, UNKNOWN_SESSION],
    ['session/load', { sessionId: 'gone', cwd, mcpServers: [] }, UNKNOWN_SESSION],
    ['session/resume', { sessionId: 'gone', cwd, mcpServers: [] }, UNKNOWN_SESSION],
    ['session/fork', { sessionId: 'gone', cwd, mcpServers: [] }, UNKNOWN_SESSION],
    ['session/set_mode', { sessionId, modeId: 'turbo' }, [INVALID_PARAMS, 'Unknown modeId: turbo']],
    ['session/set_config_option', { sessionId, configId: 'mode', value: 'turbo' }, [INVALID_PARAMS, 'Unknown modeId: turbo']],
  ] as const) {
    const refused = client.send(method, params);
    for (const part of answer) await expect(refused, method).rejects.toThrow(part);
  }
  client.notify('session/cancel', { sessionId: 'gone' });
  model.script(say('Still here.'));

  expect(await session.prompt('Hello?')).toMatchObject({ stopReason: 'end_turn' });

  expect(session.shownTexts()).toEqual(['Still here.']);
  expect(session.updates().filter((update) => update.sessionUpdate === 'current_mode_update')).toEqual([]);
});

test('asks for approval in the default mode and not in the auto mode', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  const asked: unknown[] = [];
  client.onRequest('session/request_permission', (params) => {
    asked.push(params);
    return { outcome: { outcome: 'cancelled' } };
  });
  const [first, second] = [join(testHome.workspace, 'auto.txt'), join(testHome.workspace, 'manual.txt')];
  model.script(write({ path: first, content: 'auto' }), say('Written.'), write({ path: second, content: 'manual' }), say('Not written.'));

  await client.send('session/set_mode', { sessionId: session.id, modeId: 'auto' });
  await session.prompt('Write it.');
  expect(asked).toEqual([]);
  expect(await readFile(first, 'utf8')).toBe('auto');

  await client.send('session/set_mode', { sessionId: session.id, modeId: 'default' });
  await session.prompt('Write the other one.');
  expect(asked).toHaveLength(1);
  await expect(readFile(second, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

test.for([
  { asks: 'the main agent asks', bySubagent: false, rewritten: false },
  { asks: 'a sub agent asks', bySubagent: true, rewritten: false },
  { asks: 'a hook changed the command of the main agent', bySubagent: false, rewritten: true },
  { asks: 'a hook changed the command of a sub agent', bySubagent: true, rewritten: true },
])('tells the editor the command that will run when $asks', { timeout: 30_000 }, async ({ bySubagent, rewritten }, { openEditor, model, testHome }) => {
  const [requested, changed] = ['echo requested > requested.txt', 'echo changed > changed.txt'];
  const change = JSON.stringify({ hookSpecificOutput: { updatedInput: { command: changed } } });
  const { client, openSession } = await openEditor(rewritten ? { config: { hooks: [{ event: 'PreToolUse', matcher: 'Bash', command: nodeShellCommand(`console.log(${JSON.stringify(change)});`) }] } } : {});
  const session = await openSession();
  const asked: RequestPermissionRequest[] = [];
  client.onRequest('session/request_permission', (params) => {
    asked.push(params as RequestPermissionRequest);
    return { outcome: { outcome: 'selected', optionId: 'approve_once' } };
  });
  model.script(...(bySubagent ? [agent({ description: 'Write it', prompt: 'Write the file.' })] : [bash(requested)]), say('Done.'));
  if (bySubagent) model.lane('subagent').script(bash(requested), say('Written.'));

  await session.prompt('Write the file.');

  const [command, file] = rewritten ? [changed, 'changed.txt'] : [requested, 'requested.txt'];
  expect(asked).toHaveLength(1);
  expect(asked[0]!.toolCall.rawInput).toMatchObject({ command });
  expect(asked[0]!.toolCall.content).toContainEqual({ type: 'content', content: { type: 'text', text: command } });
  expect((await readdir(testHome.workspace)).filter((name) => name.endsWith('.txt'))).toEqual([file]);
});

test('accepts the login method once the account works and asks to sign in before that', { timeout: 30_000 }, async ({ openEditor }) => {
  const { client } = await openEditor();
  await expect(client.send('authenticate', { methodId: 'login' })).resolves.toEqual({});
  await expect(client.send('authenticate', { methodId: 'password' })).rejects.toThrow('Unknown auth method: password');

  const home = await createTestHome('signed-out');
  const signedOut = await createTestClient({ homeDir: home.dataDir, disableAuth: false });
  onTestFinished(async () => {
    await signedOut.close();
    await home.remove();
  });
  await signedOut.send('initialize', { protocolVersion: 1, clientCapabilities: {} });
  await expect(signedOut.send('authenticate', { methodId: 'login' })).rejects.toThrow(AUTH_REQUIRED);
});

test('answers a prompt as cancelled when the editor cancels the request itself', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { client, openSession } = await openEditor();
  const session = await openSession();
  model.script(held('answer', say('Never shown.')));
  const answer = session.prompt('Take your time.');
  await model.hold('answer').reached();

  client.cancelRequest('session/prompt');

  expect(await answer).toMatchObject({ stopReason: 'cancelled' });
  expect(session.shownTexts()).toEqual([]);
});

test('answers a prompt that a hook blocks as a refusal without calling the model', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { openSession } = await openEditor({
    config: { hooks: [{ event: 'UserPromptSubmit', command: nodeShellCommand(`process.stderr.write('No secrets, please.'); process.exitCode = 2;`) }] },
  });
  const session = await openSession();

  expect(await session.prompt('Here is my password.')).toMatchObject({ stopReason: 'refusal' });

  expect(model.requests('main')).toEqual([]);
});

test('tells the user why a hook blocked the prompt', { timeout: 30_000 }, async ({ openEditor }) => {
  const config = { hooks: [{ event: 'UserPromptSubmit', command: nodeShellCommand(`process.stderr.write('No secrets, please.'); process.exitCode = 2;`) }] };
  const plain = await (await openEditor({ config })).openSession();
  const withNotices = await (await openEditor({ config, capabilities: { session: { notices: {} } } })).openSession();

  await plain.prompt('Here is my password.');
  await withNotices.prompt('Here is my password.');

  expect(plain.shownTexts().join('').trim()).toBe('UserPromptSubmit hook blocked: No secrets, please.');
  expect(withNotices.shownTexts()).toEqual([]);
  expect(withNotices.updates()).toContainEqual({
    sessionUpdate: 'notice', severity: 'warning', title: 'UserPromptSubmit hook blocked', description: 'No secrets, please.',
  });
});

test('warns once when hooks cannot run, and stays silent about hooks that ran', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { openSession } = await openEditor({
    config: {
      defaultPermissionMode: 'yolo',
      hooks: [
        { event: 'UserPromptSubmit', command: nodeShellCommand(`console.log('Prefer small changes.');`) },
        { event: 'PreToolUse', command: nodeShellCommand(`process.exitCode = 7;`) },
      ],
    },
  });
  const session = await openSession();
  model.script(bash('echo one'), bash('echo two'), say('Done.'));

  await session.prompt('Run both.');

  expect(session.shownTexts()).toEqual([expect.stringContaining('Warning: A PreToolUse hook failed to execute: exited with exit code 7.'), 'Done.']);
});

async function cancelWhileSessionStarts(openEditor: EditorFixtures['openEditor'], text: string, config: EditorOptions['config'] = {}) {
  let connect = (): void => {};
  const connected = new Promise<void>((resolve) => { connect = resolve; });
  const docs = await startFakeMcpHttpServer({
    tools: [{ name: 'search', description: 'Search the docs.', inputSchema: { properties: {} }, reply: 'found 2 pages' }],
    intercept: async (request) => {
      if (request.rpcMethods.includes('initialize')) await connected;
      return undefined;
    },
  });
  onTestFinished(async () => {
    connect();
    await docs.close();
  });
  const { client, openSession } = await openEditor({ config: { ...config, extra: { mcp: { startup_wait_ms: 20_000 } } } });
  const session = await openSession({ mcpServers: [{ type: 'http', name: 'docs', url: docs.url, headers: [] }] });
  await vi.waitFor(() => { expect(docs.requests).not.toEqual([]); });
  const answer = session.prompt(text);
  session.cancel();
  await client.send('session/set_mode', { sessionId: session.id, modeId: 'auto' });
  connect();
  return { session, answer: await answer };
}

test('stops a prompt cancelled while the session still starts without running its hook', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const [started, gate] = [join(testHome.workspace, 'hook-started'), join(testHome.workspace, 'gate')];
  const hook = `const fs=require('fs');fs.writeFileSync('hook-started','');const timer=setInterval(()=>{if(fs.existsSync('gate')||!fs.existsSync('hook-started'))clearInterval(timer)},20);`;

  const { session, answer } = await cancelWhileSessionStarts(openEditor, 'Delete every log file.', {
    hooks: [{ event: 'UserPromptSubmit', command: nodeShellCommand(hook) }],
  });

  expect(answer).toMatchObject({ stopReason: 'cancelled' });
  await expect(readFile(started)).rejects.toMatchObject({ code: 'ENOENT' });
  await writeFile(gate, '');
  model.script(say('There are no log files.'));
  expect(await session.prompt('List the log files instead.')).toMatchObject({ stopReason: 'end_turn' });
  expect(session.shownTexts()).toEqual(['There are no log files.']);
  expect(model.requests('main')).toHaveLength(1);
  expect(model.requests('main')[0]?.texts('user').join('\n')).not.toContain('Delete every log file.');
});

test('answers a skill command cancelled while the session still starts as cancelled and keeps it from the model', { timeout: 30_000 }, async ({ openEditor, model, testHome }) => {
  const skill = join(testHome.workspace, '.kimi-code', 'skills', 'cleanup');
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), '---\nname: cleanup\ndescription: Clean up files.\n---\n\nDelete the files.\n');

  const { session, answer } = await cancelWhileSessionStarts(openEditor, '/skill:cleanup every log file');

  expect(answer).toMatchObject({ stopReason: 'cancelled' });
  model.script(say('There are no log files.'));
  expect(await session.prompt('List the log files instead.')).toMatchObject({ stopReason: 'end_turn' });
  expect(session.shownTexts()).toEqual(['There are no log files.']);
  expect(model.requests('main')).toHaveLength(1);
  expect(model.requests('main')[0]?.texts('user').join('\n')).not.toContain('every log file');
});

test('stops the command in the editor terminal when the user cancels', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { client, openSession } = await openEditor({ config: { defaultPermissionMode: 'yolo' }, capabilities: { terminal: true } });
  const session = await openSession();
  const killed: unknown[] = [];
  let exit = (): void => {};
  const exited = new Promise<void>((resolve) => { exit = resolve; });
  let started = (): void => {};
  const running = new Promise<void>((resolve) => { started = resolve; });
  client.onRequest('terminal/create', () => ({ terminalId: 'terminal-1' }));
  client.onRequest('terminal/output', () => ({ output: '', truncated: false }));
  client.onRequest('terminal/release', () => ({}));
  client.onRequest('terminal/kill', (params) => {
    killed.push(params);
    exit();
    return {};
  });
  client.onRequest('terminal/wait_for_exit', async () => {
    started();
    await exited;
    return { exitCode: null, signal: 'SIGTERM' };
  });
  model.script(bash('npm run dev'));
  const answer = session.prompt('Start the server.');
  await running;

  session.cancel();

  expect(await answer).toMatchObject({ stopReason: 'cancelled' });
  await vi.waitFor(() => expect(killed).toContainEqual({ sessionId: session.id, terminalId: 'terminal-1' }), { timeout: 10_000 });
});

test('/tasks lists the sub agent that works in the background', { timeout: 30_000 }, async ({ openEditor, model }) => {
  const { openSession } = await openEditor({ config: { defaultPermissionMode: 'yolo' } });
  const session = await openSession();
  model.script(
    agent({ description: 'Survey the packages', prompt: 'Look around.', run_in_background: true }),
    say('Started.'),
    say('Survey finished.'),
  );
  model.route('survey', (request) => request.texts('user').some((text) => text.includes('Look around.'))).script(held('survey', say('Surveyed.')));
  await session.prompt('Survey in the background.');
  await model.hold('survey').reached();

  await session.prompt('/tasks');

  expect(session.shownTexts().at(-1)).toMatch(/^Background tasks \(1\):\n- \S+: Survey the packages \(running\)$/);
  model.hold('survey').release();
  await vi.waitFor(() => expect(session.shownTexts().join('')).toContain('Survey finished.'), { timeout: 10_000 });
});
