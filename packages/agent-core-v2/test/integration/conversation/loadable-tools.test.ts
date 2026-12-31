import { deferred, startFakeMcpHttpServer, type FakeMcpHttpServer, type FakeMcpTool } from '@moonshot-ai/testkit/fixtures';
import { batch, call, held, say, type ModelRequest, type ScriptedStep } from '@moonshot-ai/testkit/model';
import { afterEach, expect, it } from 'vitest';

import { createDecorator } from '#/_base/di/instantiation';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { IAgentLoopService } from '#/agent/loop/loop';
import type { NativeAgentTool } from '#/agent/toolExecutor/toolExecutor';
import { IConfigService } from '#/app/config/config';
import { IFeatureManager } from '#/app/feature/featureManager';
import { Feature } from '#/features/feature';
import { McpConnectionManager } from '#/mcpCore/connection-manager';

import { mcpServices, openTestAgent, permissionModeServices, useTestkitModel, type TestAgentContext } from '../../harness';

const model = useTestkitModel();
const CANNOT_LOAD = { image_in: false, video_in: false, thinking: false, tool_use: true, maxContextSize: 128_000 };
const CAN_LOAD = { ...CANNOT_LOAD, dynamically_loaded_tools: true };
const takes = (...names: string[]) => ({ type: 'object', properties: Object.fromEntries(names.map((name) => [name, { type: 'string' }])), required: names });
const tool = (name: string, needs = 'text', description = `Runs ${name}.`): FakeMcpTool => ({ name, description, inputSchema: takes(needs), reply: `${name} ran` });

type Server = 'docs' | 'crm' | 'chat';
let session: TestAgentContext;
let manager: McpConnectionManager;
let servers: Partial<Record<Server, FakeMcpHttpServer>>;

afterEach(async () => {
  await session.dispose();
  await manager.shutdown();
  await Promise.all(Object.values(servers).map((server) => server.close()));
});

const connect = (name: Server, deferredTools = name === 'docs') => manager.connect(name, { transport: 'http', url: servers[name]!.url, deferred: deferredTools });

async function start(only?: readonly string[]): Promise<void> {
  session = await openTestAgent(mcpServices({ manager }), permissionModeServices('yolo'), { model: model() });
  session.configure({ tools: only, modelCapabilities: CAN_LOAD });
}

/** Opens a session with MCP servers: the model has to load the tools of `docs`, and has the tools of `crm` from the start. `only` limits the agent to some tools. */
async function open(tools: { readonly docs?: readonly FakeMcpTool[]; readonly crm?: readonly FakeMcpTool[]; readonly only?: readonly string[] }): Promise<void> {
  manager = new McpConnectionManager();
  servers = {};
  for (const name of ['docs', 'crm'] as const) {
    if (tools[name] === undefined) continue;
    servers[name] = await startFakeMcpHttpServer({ tools: tools[name] });
    await connect(name);
  }
  await start(tools.only);
}

async function change(name: Server, edit: (server: FakeMcpHttpServer) => void): Promise<void> {
  edit(servers[name]!);
  await manager.reconnect(name);
}

const turnOff = (...disabled: string[]) => session.get(IConfigService).set('tools', { disabled });
const requests = () => model().requests('main');
const last = () => requests().at(-1)!;

/** Sends a message, plays the model's steps, and returns what each tool call of the turn gave back. */
async function ask(...steps: ScriptedStep[]): Promise<string[]> {
  const text = `Request ${requests().length}.`;
  const ended = session.untilTurnEnd();
  model().script(...steps, say('Done.'));
  await session.rpc.prompt({ input: [{ type: 'text', text }] });
  await ended;
  const { messages } = last().view;
  return messages.slice(messages.findIndex((message) => message.text.includes(text)))
    .filter(({ role }) => role === 'tool').map((message) => message.text.replace(/^Wall time: [\d.]+ seconds\n/, ''));
}

async function compact(): Promise<void> {
  model().lane('compaction').script(say('Summary.'));
  const compacted = session.once('compaction.completed');
  await session.rpc.beginCompaction({});
  await compacted;
}

const select = (...names: string[]) => call('select_tools', { names });
const use = (name: string, args: Record<string, unknown> = { text: 'x' }) => call(name, args, { invalid: true });
const names = (request: ModelRequest) => request.view.tools.map(({ name }) => name);
const mcpNames = (request: ModelRequest) => names(request).filter((name) => name.startsWith('mcp__') || name === 'select_tools');

/** What a request says about tools coming and going, one line for each announcement. */
const announced = (request: ModelRequest) => request.texts('user').flatMap((text) => {
  const blocks = [...text.matchAll(/<tools_(added|removed)>\n([^<]*)\n</g)].map(([, kind, list]) => `${kind!} ${list!.replaceAll('\n', ', ')}`);
  return blocks.length === 0 ? [] : [blocks.join('; ')];
});
const EMPTY = 'No tools are currently available for dynamic loading in this session.';
const saysEmpty = (request: ModelRequest) => request.texts('user').filter((text) => text.includes(EMPTY)).length;
const updateReminders = (request: ModelRequest) => request.texts('user').filter((text) =>
  text.includes('not applied in this session.'));
const updates = (request: ModelRequest) => updateReminders(request).flatMap((text) =>
  [...text.matchAll(/"([^"]+)"/g)].map((match) => match[1]!));

interface Definition { readonly name: string; readonly description: string; readonly parameters: { readonly required: readonly string[] } }
interface SentMessage { readonly tools?: readonly { readonly function: Definition }[]; readonly unload_tools?: readonly string[] }

/** The definitions a request loads and unloads along the conversation, such as "mcp__docs__write(text): Runs write." or "unload mcp__docs__write". */
const definitions = (request: ModelRequest) => (request.body as { readonly messages: readonly SentMessage[] }).messages.flatMap(({ tools = [], unload_tools: gone = [] }) => [
  ...tools.map(({ function: { name, description, parameters } }) => `${name}(${parameters.required.join(', ')}): ${description}`),
  ...gone.map((name) => `unload ${name}`),
]);

const failed = (...lines: string[]) => ['<system>ERROR: Tool execution failed.</system>', ...lines].join('\n');
const usable = (name: string) => `"${name}" is already available — call it directly; select_tools is only for names in the <tools_added> announcements.`;
const turnedOff = (name: string) =>
  `"${name}" is disabled by the current tool policy. select_tools cannot enable it. Do not retry unless the policy changes; use an available tool instead.`;
const gone = (name: string) =>
  `"${name}" was previously selected or loaded but is no longer registered. select_tools cannot restore it. Do not select it again unless a new <tools_added> announcement lists it.`;
const unknown = (name: string, advice: string) =>
  `Unknown tool: ${name}. This name is not in the current loadable tool list. select_tools only loads exact announced names; it cannot search for capabilities or install tools. ${advice}`;
const similar = (name: string, ...candidates: string[]) => unknown(name, `Did you mean: ${candidates.join(', ')}? Use an exact listed name.`);
const nothingLike = (name: string, left: string) => unknown(name, `${left} Do not guess aliases; use an available tool or tell the user what capability is missing.`);
const NOTHING_LEFT = 'No additional tools can be loaded right now; use the tools you already have.';
const failedBefore = (name: string, times: number) => `"${name}" has already failed selection ${times} times. Stop retrying this name until its availability changes.`;
const mustReload = (name: string) => `Tool "${name}" has a schema update. Use select_tools to load the updated schema before calling it again.`;

it('the model loads announced tools by name and learns why any other name cannot be loaded', async () => {
  await open({ docs: [tool('write'), tool('search'), tool('archive'), tool('archive_all')], crm: [tool('lookup')] });
  await turnOff('Bash', 'mcp__github__*');
  expect(await ask(
    batch(select('mcp__docs__write', 'mcp__docs__search', 'mcp__docs__write'), select('mcp__docs__write')),
    select('mcp__docs__search', 'Read', 'mcp__crm__lookup', 'Bash', 'mcp__github__get_issue'),
    select('MCP__DOCS__ARCHIVE'),
    select('mcp__archi', 'mcp__docs', 'old_archive', 'ar', 'CreateIssue'),
    use('mcp__docs__write'),
    use('mcp__docs__archive'),
    use('mcp__docs__write', {}),
    use('mcp__docs__missing'),
  )).toEqual([
    'Loaded: mcp__docs__write, mcp__docs__search',
    'Loaded: mcp__docs__write',
    ['Already available: mcp__docs__search', usable('Read'), usable('mcp__crm__lookup'), turnedOff('Bash'), turnedOff('mcp__github__get_issue')].join('\n'),
    failed(similar('MCP__DOCS__ARCHIVE', 'mcp__docs__archive')),
    failed(
      similar('mcp__archi', 'mcp__docs__archive', 'mcp__docs__archive_all'),
      similar('mcp__docs', 'mcp__docs__archive', 'mcp__docs__archive_all', 'mcp__docs__search'),
      similar('old_archive', 'mcp__docs__archive'),
      nothingLike('ar', 'Loadable tools: mcp__docs__archive, mcp__docs__archive_all.'),
      nothingLike('CreateIssue', 'Loadable tools: mcp__docs__archive, mcp__docs__archive_all.'),
    ),
    'write ran',
    'archive ran',
    expect.stringContaining("must have required property 'text'"),
    failed('Tool "mcp__docs__missing" not found'),
  ]);

  const [first, second] = requests();
  expect(names(first!)).toContain('Read');
  expect(names(first!)).not.toContain('Bash');
  expect(mcpNames(first!)).toEqual(['mcp__crm__lookup', 'select_tools']);
  expect(first!.view.messages[0]!.text).toContain('Use the select_tools tool with exact names to load full definitions');
  expect(definitions(first!)).toEqual([]);
  expect(definitions(second!)).toEqual(['mcp__docs__search(text): Runs search.', 'mcp__docs__write(text): Runs write.']);
  expect(definitions(last())).toEqual(definitions(second!));
  expect(announced(last())).toEqual(['added mcp__docs__archive, mcp__docs__archive_all, mcp__docs__search, mcp__docs__write']);
  expect(last().view.tools).toEqual(first!.view.tools);
});

it('the model is told to stop guessing after repeated failures, until the tools or the settings change', async () => {
  await open({ docs: [tool('readFile'), tool('h'), tool('c'), tool('d'), tool('e')] });
  await turnOff();
  const listed = (name: string) => nothingLike(name, 'Loadable tools: mcp__docs__c, mcp__docs__d, mcp__docs__e, mcp__docs__h, mcp__docs__readFile.');
  const inRow = (calls: number) => `${calls} consecutive select_tools calls failed without making any tool available. Stop guessing names or retrying unavailable tools. ` +
    'Use only exact names from the current announcements, use tools already available, or tell the user what capability is missing.';
  expect(await ask(
    select('Ghost', 'ghost'),
    select('Ghost', 'ghost'),
    select('phantom'),
    select('mcp__docs__readFile', 'ghost'),
    select('MCP__DOCS__READFILE'),
    select('mcp__docs__readFile'),
    select('MCP__DOCS__READFILE'),
    select('Read'),
  )).toEqual([
    failed(listed('Ghost'), listed('ghost')),
    failed(listed('Ghost'), listed('ghost'), failedBefore('Ghost', 2), failedBefore('ghost', 2)),
    failed(listed('phantom'), inRow(3)),
    ['Loaded: mcp__docs__readFile', listed('ghost'), failedBefore('ghost', 3)].join('\n'),
    failed(similar('MCP__DOCS__READFILE', 'mcp__docs__readFile')),
    'Already available: mcp__docs__readFile',
    failed(similar('MCP__DOCS__READFILE', 'mcp__docs__readFile')),
    usable('Read'),
  ]);

  const left = (name: string) => nothingLike(name, 'Loadable tools: mcp__docs__c, mcp__docs__d, mcp__docs__e, mcp__docs__h.');
  expect(await ask(select('ghost'), select('ghost'))).toEqual([failed(left('ghost'), failedBefore('ghost', 4)), failed(left('ghost'), failedBefore('ghost', 5))]);
  await manager.reconnect('docs');
  await compact();
  expect(await ask(select('ghost'))).toEqual([failed(listed('ghost'), failedBefore('ghost', 6), inRow(3))]);

  const twice = (name: string) => ask(select(name), select(name));
  const counted = (reply: string, name = 'ghost') => [failed(reply), failed(reply, failedBefore(name, 2))];
  await turnOff('Bash');
  await ask();
  await turnOff();
  expect(await twice('ghost')).toEqual(counted(listed('ghost')));
  await turnOff('Bash');
  expect(await twice('Bash')).toEqual(counted(turnedOff('Bash'), 'Bash'));
  await change('docs', (server) => server.addTool(tool('f')));
  expect(await twice('ghost')).toEqual(counted(nothingLike('ghost', 'Select only exact names from the current announcements.')));
  await change('docs', (server) => server.removeTool('f'));
  expect(await twice('ghost')).toEqual(counted(listed('ghost')));
  expect(await ask(select('mcp__docs__f'))).toEqual([expect.stringContaining('Unknown tool: mcp__docs__f.')]);
  await change('docs', (server) => server.addTool(tool('f')));
  expect(await ask(select('mcp__docs__f'))).toEqual(['Loaded: mcp__docs__f']);

  await ask(select('ghost'), select('ghost'));
  model().lane('subagent').script(select('ghost'), say('Nothing found.'));
  await ask(call('Agent', { description: 'look around', prompt: 'Look around.' }));
  expect(model().requests('subagent').at(-1)!.texts('tool')).toEqual([failed(nothingLike('ghost', 'Select only exact names from the current announcements.'))]);
  expect(await ask(select('ghost'))).toEqual([failed(listed('ghost'), failedBefore('ghost', 3), inRow(3))]);
});

it('tools that come, go or change during a session are announced once, and a changed tool must be loaded again', async () => {
  await open({ docs: [tool('write'), tool('search')] });
  await ask(select('mcp__docs__write'));
  const turn = ask(held('thinking', use('mcp__docs__write')));
  await model().hold('thinking').reached();
  await change('docs', (server) => { server.removeTool('search'); server.addTool(tool('archive')); });
  model().hold('thinking').release();
  expect(await turn).toEqual(['write ran']);
  const history = ['added mcp__docs__search, mcp__docs__write', 'removed mcp__docs__search; added mcp__docs__archive'];
  expect(announced(last())).toEqual(history);
  expect(saysEmpty(last())).toBe(0);

  const updatedInput = {
    type: 'object',
    properties: { title: { type: 'string' }, notify: { type: 'boolean', default: true } },
    required: ['title'],
  };
  await change('docs', (server) => {
    server.updateTool('write', { inputSchema: updatedInput, description: 'Runs the new write.' });
    server.updateTool('archive', { description: 'Runs the new archive.' });
  });
  const draft = { title: 'Draft', notify: false };
  expect(await ask(use('mcp__docs__write'), select('mcp__docs__write', 'mcp__docs__archive'), use('mcp__docs__write', draft)))
    .toEqual([failed(mustReload('mcp__docs__write')), 'Loaded: mcp__docs__write, mcp__docs__archive', 'write ran']);
  const beforeWrite = requests().at(-2)!.body as { messages: readonly SentMessage[] };
  const write = beforeWrite.messages.flatMap(({ tools }) => tools ?? []).findLast((tool) => tool.function.name === 'mcp__docs__write');
  expect(write?.function.parameters).toMatchObject(updatedInput);
  const calls = servers.docs!.requests.filter(({ rpcMethods }) => rpcMethods.includes('tools/call'));
  expect(calls).toHaveLength(2);
  expect(JSON.parse(calls[1]!.body)).toMatchObject({ params: { name: 'write', arguments: draft } });
  history.push('removed mcp__docs__write; added mcp__docs__write');
  const seen = [
    'mcp__docs__write(text): Runs write.',
    'unload mcp__docs__write',
    'mcp__docs__archive(text): Runs archive.',
    'mcp__docs__write(title): Runs the new write.',
  ];
  expect(announced(last())).toEqual(history);
  expect(definitions(last())).toEqual(seen);

  await change('docs', (server) => server.updateTool('write', { description: 'Runs the newest write.' }));
  expect(await ask(use('mcp__docs__write', { title: 'x' }), select('mcp__docs__write'))).toEqual(['write ran', 'Already available: mcp__docs__write']);
  expect(announced(last())).toEqual(history);
  expect(updates(last())).toEqual([]);

  await change('docs', (server) => server.updateTool('write', { inputSchema: takes('text') }));
  expect(await ask(select('mcp__docs__write'), use('mcp__docs__write'))).toEqual(['Loaded: mcp__docs__write', 'write ran']);
  await change('docs', (server) => server.removeTool('archive'));
  await ask();
  expect(saysEmpty(last())).toBe(0);
  await change('docs', (server) => server.removeTool('write'));
  expect(await ask(select('mcp__docs__write', 'mcp__docs__writ'))).toEqual([failed(gone('mcp__docs__write'), nothingLike('mcp__docs__writ', NOTHING_LEFT))]);
  history.push('removed mcp__docs__write; added mcp__docs__write', 'removed mcp__docs__archive', 'removed mcp__docs__write');
  seen.push('unload mcp__docs__write', 'mcp__docs__write(text): Runs the newest write.', 'unload mcp__docs__archive', 'unload mcp__docs__write');
  expect(announced(last())).toEqual(history);
  expect(definitions(last())).toEqual(seen);
  expect(saysEmpty(last())).toBe(1);
});

it('a tool the model already has keeps its definition, and the model hears once that it was updated', async () => {
  await open({ docs: [tool('write')], crm: [tool('lookup'), tool('report'), tool('quote'), tool('merge')] });
  await ask();
  await turnOff('mcp__crm__merge');
  await change('crm', (server) => {
    for (const name of ['lookup', 'report', 'merge']) server.updateTool(name, { inputSchema: takes('id') });
    server.updateTool('quote', { description: 'Runs the new quote.' });
  });
  expect(await ask(use('mcp__crm__lookup', { id: '1' }), use('mcp__crm__quote'))).toEqual(['lookup ran', 'quote ran']);
  await connect('crm', true);
  expect(await ask(select('mcp__crm__quote'))).toEqual([usable('mcp__crm__quote')]);
  expect(updates(last())).toEqual(['mcp__crm__lookup', 'mcp__crm__report']);
  expect(updateReminders(last())).toEqual([
    expect.stringContaining('Tools "mcp__crm__lookup", "mcp__crm__report" have updates, but the updates are not applied in this session. Continue using the currently registered versions.'),
  ]);
  await turnOff();
  await ask();
  expect(updates(last())).toEqual(['mcp__crm__lookup', 'mcp__crm__report', 'mcp__crm__merge']);
  expect(updateReminders(last())).toHaveLength(2);
  expect(announced(last())).toEqual(['added mcp__docs__write']);

  await compact();
  await ask();
  await ask();
  expect(updates(last())).toEqual(['mcp__crm__lookup', 'mcp__crm__merge', 'mcp__crm__report']);
  expect(updateReminders(last())).toEqual([
    expect.stringContaining('Tools "mcp__crm__lookup", "mcp__crm__merge", "mcp__crm__report" have updates, but the updates are not applied in this session. Continue using the currently registered versions.'),
  ]);

  await change('crm', (server) => { server.addTool(tool('invoice')); server.removeTool('quote'); });
  expect(await ask(select('mcp__crm__invoice'), use('mcp__crm__invoice'))).toEqual(['Loaded: mcp__crm__invoice', 'invoice ran']);
  expect(announced(last())).toEqual(['added mcp__docs__write', 'removed mcp__crm__quote; added mcp__crm__invoice']);
  expect(definitions(last())).toEqual(['mcp__crm__invoice(text): Runs invoice.']);
  expect(last().view.tools).toEqual(requests()[0]!.view.tools);
});

it('calling a tool that went away explains what happened to it', async () => {
  await open({ docs: [tool('write'), tool('search')], crm: [tool('lookup')] });
  const reached = deferred();
  const answer = deferred();
  servers.chat = await startFakeMcpHttpServer({
    tools: [tool('send')],
    async intercept({ rpcMethods }) {
      if (!rpcMethods.includes('tools/call')) return undefined;
      reached.resolve();
      await answer.promise;
      return undefined;
    },
  });
  await connect('chat');
  await session.rpc.registerTool({ name: 'Dashboard', description: 'Opens the dashboard.', parameters: takes(), disclosure: 'deferred' });
  const opening = ask(use('Dashboard', {}), select('mcp__docs__write', 'Dashboard'), use('Dashboard', {}));
  await session.untilToolCall({ output: 'opened' });
  await session.untilToolCall({ output: 'opened again' });
  expect(await opening).toEqual(['opened', 'Loaded: mcp__docs__write, Dashboard', 'opened again']);
  await session.rpc.unregisterTool({ name: 'Dashboard' });
  await manager.remove('docs');
  expect(await ask(use('Dashboard', {}), use('mcp__docs__write'), use('mcp__docs__search'), select('mcp__docs__write'), select('mcp__docs__write'))).toEqual([
    failed('Tool "Dashboard" was loaded but is no longer registered. Do not retry it unless it becomes available again.'),
    failed('Tool "mcp__docs__write" was loaded but its MCP server is currently disconnected. It may become available again when the server reconnects; do not retry immediately.'),
    failed('Tool "mcp__docs__search" not found'),
    failed(gone('mcp__docs__write')),
    failed(gone('mcp__docs__write'), failedBefore('mcp__docs__write', 2)),
  ]);

  await turnOff('mcp__docs__write');
  expect(await ask(select('mcp__docs__write'))).toEqual([failed(turnedOff('mcp__docs__write'))]);
  await turnOff();

  await manager.remove('crm');
  expect(await ask(use('mcp__crm__lookup'))).toEqual([failed('Tool "mcp__crm__lookup" not found')]);
  await Promise.all([connect('docs'), connect('crm')]);
  expect(await ask(use('mcp__docs__write'), select('mcp__docs__write', 'mcp__crm__lookup'), use('mcp__docs__write'), use('mcp__crm__lookup'))).toEqual([
    expect.stringContaining('was loaded but is no longer active'),
    `Loaded: mcp__docs__write\n${usable('mcp__crm__lookup')}`,
    'write ran',
    'lookup ran',
  ]);
  const sending = ask(use('mcp__chat__send'), use('mcp__docs__write'), use('mcp__docs__search'), use('mcp__crm__lookup'), select('mcp__docs__write'));
  await reached.promise;
  await Promise.all((['chat', 'docs', 'crm'] as const).map((name) => manager.markRemoved(name)));
  const uninstalled = (name: string) => failed(`MCP server for tool "${name}" has been removed (plugin uninstalled or config deleted). Do not call this tool again.`);
  expect(await sending).toEqual([
    failed('No result was received for this MCP call. The outcome is unknown. The tool may already have run. Retrying could duplicate its effects.'),
    ...['mcp__docs__write', 'mcp__docs__search', 'mcp__crm__lookup'].map(uninstalled),
    failed(gone('mcp__docs__write')),
  ]);
  answer.resolve();
});

it('tools the user turns off leave the list the model can load from, and come back when turned on', async () => {
  await open({ docs: [tool('write'), tool('search')] });
  await turnOff('mcp__docs__*');
  await ask();
  expect(announced(last())).toEqual([]);
  await turnOff('mcp__docs__search');
  expect(await ask(select('mcp__docs__write'))).toEqual(['Loaded: mcp__docs__write']);
  await turnOff('mcp__docs__write');
  expect(await ask(use('mcp__docs__write'), select('mcp__docs__write', 'mcp__docs__search'))).toEqual([
    failed('Tool "mcp__docs__write" is disabled by the active tool policy'),
    `Loaded: mcp__docs__search\n${turnedOff('mcp__docs__write')}`,
  ]);
  await turnOff('mcp__docs__write', 'Bash');
  await ask();
  await turnOff();
  expect(await ask(select('mcp__docs__write'), use('mcp__docs__write'))).toEqual(['Loaded: mcp__docs__write', 'write ran']);
  expect(announced(last())).toEqual(['added mcp__docs__write', 'removed mcp__docs__write; added mcp__docs__search', 'added mcp__docs__write']);
  expect(definitions(last())).toEqual([
    'mcp__docs__write(text): Runs write.',
    'unload mcp__docs__write',
    'mcp__docs__search(text): Runs search.',
    'mcp__docs__write(text): Runs write.',
  ]);
});

it('an agent limited to some tools gets only those, and loads only the ones it may use', async () => {
  await open({ docs: [tool('write'), tool('search')], crm: [tool('lookup')], only: ['Read', 'Bash', 'mcp__docs__write'] });
  await turnOff('Bash');
  expect(await ask(select('mcp__docs__write', 'mcp__docs__search', 'mcp__crm__lookup', 'Bash', 'Edit'), use('mcp__docs__write'), use('mcp__docs__search'), select('mcp__docs__sear'))).toEqual([
    ['Loaded: mcp__docs__write', ...['mcp__docs__search', 'mcp__crm__lookup', 'Bash', 'Edit'].map(turnedOff)].join('\n'),
    'write ran',
    failed('Tool "mcp__docs__search" is disabled by the active tool policy'),
    failed(nothingLike('mcp__docs__sear', NOTHING_LEFT)),
  ]);
  expect(names(last())).toEqual(['Read', 'select_tools']);
  await session.rpc.setActiveTools({ names: ['Read', 'mcp__docs__search'] });
  expect(await ask(select('mcp__docs__write', 'mcp__docs__search'), use('mcp__docs__search'))).toEqual([`Loaded: mcp__docs__search\n${turnedOff('mcp__docs__write')}`, 'search ran']);
  expect(announced(last())).toEqual(['added mcp__docs__write', 'removed mcp__docs__write; added mcp__docs__search']);

  await session.dispose();
  await start(['Read', 'mcp__docs__write']);
  await turnOff('select_tools');
  model().expectCacheBreak('a new session without select_tools', { at: 'header' });
  await ask();
  expect(names(last())).toEqual(['Read']);
});

it('tools that need files or commands are offered where those work, and keep their place when they stop working for a while', async () => {
  await open({});
  const working = () => session.get(IAgentEnvironmentService).inspect().capabilities as Set<string>;
  const inEnvironment = (request: ModelRequest) => names(request).filter((name) => ['Agent', 'Bash', 'Edit', 'Glob', 'Grep', 'Read', 'Write'].includes(name));
  const list = () => ask(call('Glob', { pattern: '*', path: '/nowhere' }));
  await list();
  const { tools } = last().view;
  expect(inEnvironment(last())).toEqual(['Agent', 'Bash', 'Edit', 'Glob', 'Grep', 'Read', 'Write']);
  working().delete('process');
  expect(await list()).toEqual([failed('Tool "Glob" is disabled by the active tool policy')]);
  working().add('process');
  expect(await list()).toEqual([failed('/nowhere does not exist')]);
  expect(last().view.tools).toEqual(tools);

  for (const [missing, left] of [['process', ['Edit', 'Read', 'Write']], ['fs', ['Agent', 'Bash', 'Read']]] as const) {
    await session.dispose();
    await start();
    working().delete(missing);
    model().expectCacheBreak(`a new session without ${missing}`, { at: 'header' });
    await ask();
    expect(inEnvironment(last())).toEqual(left);
  }
});

class ReportNow implements NativeAgentTool {
  declare readonly _serviceBrand: undefined;
  readonly name: string = 'ReportNow';
  readonly description = 'Runs a report.';
  readonly parameters = takes('text');
  readonly prepare = () => ({ type: 'execute' as const, prepared: { approvalRule: this.name } });
  readonly execute = () => ({ content: [{ type: 'text' as const, text: `${this.name} ran` }] });
}
class ReportLater extends ReportNow {
  override readonly name = 'ReportLater';
}
class Reports extends Feature {
  static override readonly name = 'reports';
  constructor() {
    super();
    this.contributeTool(createDecorator<NativeAgentTool>('reportNow'), ReportNow, { name: 'ReportNow' });
    this.contributeTool(createDecorator<NativeAgentTool>('reportLater'), ReportLater, { name: 'ReportLater', disclosure: 'deferred' });
  }
}

it('a feature brings its tools when it is added, and takes them along when it is removed', async () => {
  await open({});
  await ask();
  session.get(IFeatureManager).provideUnit(Reports);
  expect(await ask(select('ReportNow', 'ReportLater'), use('ReportNow'), use('ReportLater'))).toEqual(['Loaded: ReportNow, ReportLater', 'ReportNow ran', 'ReportLater ran']);
  await session.get(IFeatureManager).unprovideUnit('reports');
  expect(await ask(use('ReportNow'), select('ReportLater')))
    .toEqual([failed('Tool "ReportNow" was loaded but is no longer registered. Do not retry it unless it becomes available again.'), failed(gone('ReportLater'))]);
  expect(announced(last())).toEqual(['added ReportLater, ReportNow', 'removed ReportLater, ReportNow']);

  await session.dispose();
  await start();
  session.get(IFeatureManager).provideUnit(Reports);
  model().expectCacheBreak('a new session with the feature', { at: 'header' });
  await ask();
  expect(names(last())).toContain('ReportNow');
  expect(names(last())).not.toContain('ReportLater');
  expect(announced(last())).toEqual(['added ReportLater']);
});

it('a session without loadable tools says nothing about them until some appear', async () => {
  await open({ docs: [], crm: [tool('lookup')] });
  await ask();
  await compact();
  await ask();
  expect(announced(last())).toEqual([]);
  expect(saysEmpty(last())).toBe(0);
  expect(last().view.tools.find(({ name }) => name === 'select_tools')!.description)
    .toContain('If you have not seen a <tools_added> announcement in this session, no tools are currently loadable — do not call select_tools.');
  expect(await ask(select('mcp__docs__write'))).toEqual([failed(nothingLike('mcp__docs__write', NOTHING_LEFT))]);
  await change('docs', (server) => server.addTool(tool('write')));
  await ask();
  expect(saysEmpty(last())).toBe(0);
  await change('docs', (server) => server.removeTool('write'));
  await ask();
  await ask();
  expect(announced(last())).toEqual(['added mcp__docs__write', 'removed mcp__docs__write']);
  expect(saysEmpty(last())).toBe(1);
});

it('after compaction the model gets one message with every change since the start, and has to load tools again', async () => {
  await open({ docs: [tool('write'), tool('search'), tool('archive')], crm: [tool('lookup')] });
  await ask(select('mcp__docs__write', 'mcp__docs__search'));
  await change('docs', (server) => { server.addTool(tool('draft')); server.addTool(tool('export')); server.updateTool('archive', { inputSchema: takes('id') }); });
  await ask();
  await change('docs', (server) => { server.removeTool('draft'); server.removeTool('search'); server.updateTool('archive', { inputSchema: takes('text') }); });
  await ask();
  expect(announced(last())).toHaveLength(3);
  await change('docs', (server) => server.addTool(tool('print')));
  await compact();
  expect(await ask(use('mcp__docs__write'), select('mcp__docs__write', 'mcp__docs__export'), use('mcp__docs__search')))
    .toEqual(['write ran', 'Loaded: mcp__docs__write, mcp__docs__export', failed('Tool "mcp__docs__search" not found')]);
  await ask();
  expect(announced(last())).toEqual([
    'added mcp__docs__archive, mcp__docs__search, mcp__docs__write',
    'removed mcp__docs__search; added mcp__docs__export, mcp__docs__print',
  ]);
  expect(definitions(last())).toEqual(['mcp__docs__export(text): Runs export.', 'mcp__docs__write(text): Runs write.']);
});

it('a model that cannot load tools gets them all up front and never sees the loading history', async () => {
  await open({ docs: [tool('write'), tool('search')], crm: [tool('lookup')] });
  session.configure({ modelCapabilities: CANNOT_LOAD });
  expect(await ask(use('mcp__docs__write'))).toEqual(['write ran']);
  expect(mcpNames(last())).toEqual(['mcp__crm__lookup', 'mcp__docs__search', 'mcp__docs__write']);
  expect(JSON.stringify(last().body)).not.toContain('"deferred"');
  const given = last().view.tools;

  await change('docs', (server) => { server.addTool(tool('archive')); server.removeTool('search'); server.updateTool('write', { description: 'Runs the new write.' }); });
  await change('crm', (server) => server.updateTool('lookup', { inputSchema: takes('id') }));
  await ask();
  expect(last().view.tools).toEqual(given);
  expect(announced(last())).toEqual(['removed mcp__docs__search']);
  expect(last().texts('user').filter((text) => text.includes('<tools_unavailable>\nmcp__docs__archive\n</tools_unavailable>'))).toHaveLength(1);
  expect(updates(last())).toEqual(['mcp__crm__lookup']);
  expect(updateReminders(last())).toEqual([
    expect.stringContaining('Tool "mcp__crm__lookup" has an update, but the update is not applied in this session. Continue using the currently registered version.'),
  ]);
  const cannotLoad = 'The current model cannot load runtime tool additions with select_tools. Do not call select_tools. Use the tool definitions provided in this request.';
  expect(last().texts('user').filter((text) => text.includes(cannotLoad))).toHaveLength(1);

  model().expectCacheBreak('the user switched to a model that loads tools', { at: 'header' });
  session.configure({ modelCapabilities: CAN_LOAD });
  expect(await ask(batch(select('mcp__docs__write', 'mcp__docs__archive'), use('mcp__crm__lookup', { id: '1' })), select('mcp__docs__write'), use('mcp__docs__archive')))
    .toEqual(['Loaded: mcp__docs__write, mcp__docs__archive', 'lookup ran', 'Already available: mcp__docs__write', 'archive ran']);
  expect(mcpNames(last())).toEqual(['mcp__crm__lookup', 'select_tools']);
  expect(announced(last())).toEqual(['added mcp__docs__search, mcp__docs__write', 'removed mcp__docs__search; added mcp__docs__archive']);
  expect(definitions(last())).toEqual(['mcp__docs__archive(text): Runs archive.', 'mcp__docs__write(text): Runs write.']);

  await change('docs', (server) => server.updateTool('write', { inputSchema: takes('title') }));
  model().expectCacheBreak('the user switched back', { at: 'header' });
  session.configure({ modelCapabilities: CANNOT_LOAD });
  expect(await ask(use('mcp__docs__write', { title: 'x' }))).toEqual(['write ran']);
  expect(last().view.tools).toEqual(given);
  expect(announced(last())).toEqual(['removed mcp__docs__search', 'added mcp__docs__write; removed mcp__docs__write']);
  expect(definitions(last())).toEqual([]);
  expect(last().view.messages.flatMap(({ calls }) => calls.map(({ name }) => name)))
    .toEqual(['mcp__docs__write', 'mcp__crm__lookup', 'mcp__docs__archive', 'mcp__docs__write']);
  expect(last().texts('tool')).toHaveLength(4);
  session.configure({ modelCapabilities: { ...CAN_LOAD, tool_use: false } });
  await ask();
  expect(last().view.tools).toEqual(given);
});

it('a reopened session keeps the tools the model had and tells it what changed meanwhile', async () => {
  await open({ docs: [tool('write'), tool('search')], crm: [tool('lookup')] });
  await ask(select('mcp__docs__write'));
  const before = last();
  const closed = session;
  await change('docs', (server) => { server.addTool(tool('archive')); server.removeTool('search'); server.updateTool('write', { description: 'Runs the new write.' }); });
  await change('crm', (server) => { server.updateTool('lookup', { description: 'Runs the new lookup.', inputSchema: takes('id') }); server.addTool(tool('quote')); });
  await connect('docs', false);
  await connect('crm', true);
  session = await closed.resumeFromWire();
  await closed.dispose();
  expect(await ask(use('mcp__docs__write'), use('mcp__crm__lookup', { id: '1' }), select('mcp__docs__write', 'mcp__docs__archive', 'mcp__crm__lookup'))).toEqual([
    'write ran',
    'lookup ran',
    `Loaded: mcp__docs__archive\nAlready available: mcp__docs__write\n${usable('mcp__crm__lookup')}`,
  ]);
  expect(last().view.tools).toEqual(before.view.tools);
  expect(announced(last())).toEqual(['added mcp__docs__search, mcp__docs__write', 'removed mcp__docs__search; added mcp__crm__quote, mcp__docs__archive']);
  expect(definitions(last())).toEqual(['mcp__docs__write(text): Runs write.', 'mcp__docs__archive(text): Runs archive.']);
  expect(updates(last())).toEqual(['mcp__crm__lookup']);
});

it('folds notified tool updates from visible history across resumes, undo, and compaction', async () => {
  await open({ crm: [tool('lookup')] });
  await ask();

  await change('crm', (server) => server.updateTool('lookup', { inputSchema: takes('id') }));
  const first = session;
  session = await first.resumeFromWire();
  await first.dispose();
  await ask();
  expect(updateReminders(last())).toHaveLength(1);
  const disclosures = session.get(IAgentLoopService).messages()
    .map((message) => message.attributes?.origin as PromptOrigin | undefined)
    .filter((origin) => origin?.kind === 'injection' && origin.variant === 'tool_update_pending')
    .map((origin) => origin?.kind === 'injection' ? origin.disclosure : undefined);
  expect(disclosures).toEqual([{ signatures: [expect.stringMatching(/^[0-9a-f]{64}$/)] }]);

  const second = session;
  session = await second.resumeFromWire();
  await second.dispose();
  await ask();
  expect(updateReminders(last())).toHaveLength(1);

  await session.rpc.undoHistory({ count: 1 });
  model().expectCacheBreak('undo branches the conversation to a new prompt');
  await ask();
  expect(updateReminders(last())).toHaveLength(1);

  await change('crm', (server) => server.updateTool('lookup', { inputSchema: takes('key') }));
  const third = session;
  session = await third.resumeFromWire();
  await third.dispose();
  await ask();
  expect(updateReminders(last())).toHaveLength(2);
  expect(updates(last())).toEqual(['mcp__crm__lookup', 'mcp__crm__lookup']);

  await compact();
  await ask();
  const afterCompact = updateReminders(last()).length;
  const fourth = session;
  session = await fourth.resumeFromWire();
  await fourth.dispose();
  await ask();
  expect(updateReminders(last())).toHaveLength(afterCompact);
});

interface SavedRecord {
  readonly type: string;
  readonly message?: { readonly content: readonly object[]; readonly origin?: { readonly variant?: string; readonly [field: string]: unknown }; readonly [field: string]: unknown };
  readonly [field: string]: unknown;
}

/** Reopens the session after `edit` turned its saved records into what an older version wrote. */
async function reopen(edit: (records: readonly SavedRecord[]) => readonly object[]): Promise<void> {
  const records = (await session.persistedWireRecords()) as readonly SavedRecord[];
  await session.dispose();
  await start();
  await session.restore(edit(records) as Awaited<ReturnType<TestAgentContext['persistedWireRecords']>>);
}

const reminder = (text: string) => ({ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` });

it('a session saved by an older version keeps its tools, and unloads a changed one before offering it again', async () => {
  await open({ docs: [tool('write'), tool('search')], crm: [tool('lookup')] });
  await ask(select('mcp__docs__write'));
  const given = last().view.tools;
  await change('docs', (server) => server.updateTool('write', { inputSchema: takes('title') }));
  await ask();
  await change('crm', (server) => server.updateTool('lookup', { description: 'Runs the new lookup.' }));
  const list = ['mcp__docs__search', 'mcp__docs__write'];
  await reopen((records) => {
    const first = records.findIndex(({ type }) => type === 'context.append_message');
    const saved = {
      ...records[first],
      message: {
        role: 'user', content: [reminder(`<tools_added>\n${list.join('\n')}\n</tools_added>`)], toolCalls: [],
        origin: { kind: 'injection', variant: 'loadable-tools', disclosure: { kind: 'snapshot', revision: 0, tools: list.map((name) => ({ name })) } },
      },
    };
    return records.toSpliced(first, 0, saved as SavedRecord).filter(({ type }) => type !== 'tools.settled').map((record) => {
      if (record === saved || record.message?.origin?.variant !== 'loadable-tools') return record;
      const text = '<tools_added>\nmcp__docs__write\n</tools_added>\n\n<tools_removed>\nmcp__docs__write\n</tools_removed>\n\nNames listed as removed are no longer loadable — do not select them.';
      return { ...record, message: { ...record.message, content: [{ ...record.message.content[0], ...reminder(text) }] } };
    });
  });
  expect(await ask(select('mcp__docs__write'))).toEqual(['Loaded: mcp__docs__write']);
  expect(last().view.tools).toEqual(given);
  expect(announced(last())).toEqual(['added mcp__docs__search, mcp__docs__write', 'removed mcp__docs__write; added mcp__docs__write']);
  expect(definitions(last())).toEqual(['mcp__docs__write(text): Runs write.', 'unload mcp__docs__write', 'mcp__docs__write(title): Runs write.']);
  model().expectCacheBreak('the user switched to a model that cannot load tools', { at: 'header' });
  session.configure({ modelCapabilities: CANNOT_LOAD });
  await ask();
  expect(announced(last())).toEqual(['added mcp__docs__write; removed mcp__docs__write']);
});

/** Turns the records into those of a version that saved each announcement as text, without a separate list of the tools. */
const announcedOnly = (records: readonly SavedRecord[], before: string, after?: string): readonly SavedRecord[] => {
  const said = (text: string): SavedRecord => ({
    type: 'context.append_message', agentId: 'main', time: 1,
    message: { role: 'user', content: [reminder(text)], toolCalls: [], origin: { kind: 'system_trigger', name: 'loadable-tools' } },
  });
  return records.filter(({ type }) => !type.startsWith('tool_select.') && type !== 'tools.settled').flatMap((record) =>
    record.message?.origin?.variant === 'dynamic_tool_schema' ? [said(before), record, ...(after === undefined ? [] : [said(after)])] : [record]);
};

it('a session saved with announcements only counts from those, and corrects what no longer holds', async () => {
  await open({ docs: [tool('write'), tool('search')], crm: [tool('lookup')] });
  await ask(select('mcp__docs__write'));
  await change('docs', (server) => { server.removeTool('search'); server.addTool(tool('archive')); server.updateTool('write', { inputSchema: takes('title') }); });
  model().expectCacheBreak('the list of tools at the start is now written from the current tools', { at: 'history' });
  const definition = { name: 'mcp__crm__lookup', description: 'Runs lookup.', parameters: takes('text') };
  await reopen((records) => announcedOnly(records, '<tools_added>\nmcp__crm__lookup\nmcp__docs__write\n</tools_added>').flatMap((record) =>
    record.message?.origin?.variant === 'dynamic_tool_schema' ? [record, { ...record, message: { ...record.message, tools: [definition] } }] : [record]));
  expect(await ask(use('mcp__docs__write'), select('mcp__docs__write', 'mcp__docs__archive', 'mcp__crm__lookup'), use('mcp__docs__write', { title: 'x' })))
    .toEqual([failed(mustReload('mcp__docs__write')), `Loaded: mcp__docs__write, mcp__docs__archive\n${usable('mcp__crm__lookup')}`, 'write ran']);
  await ask();
  expect(definitions(last()).filter((line) => line.includes('mcp__crm__'))).toEqual([]);
  expect(announced(last())).toEqual(['added mcp__docs__archive, mcp__docs__write', 'added mcp__crm__lookup, mcp__docs__write', 'removed mcp__crm__lookup']);
  expect(mcpNames(last())).toEqual(['mcp__crm__lookup', 'select_tools']);
});

it('a session saved with announcements only stays silent when its last tool was already announced as gone', async () => {
  await open({ docs: [tool('write')] });
  await ask(select('mcp__docs__write'));
  await change('docs', (server) => server.removeTool('write'));
  model().expectCacheBreak('no tools are left to list at the start', { at: 'history' });
  const block = (kind: string) => `<tools_${kind}>\nmcp__docs__write\n</tools_${kind}>`;
  await reopen((records) => announcedOnly(records, block('added'), block('removed')));
  await ask();
  await ask();
  expect(announced(last())).toEqual(['added mcp__docs__write', 'removed mcp__docs__write']);
  expect(saysEmpty(last())).toBe(0);
});
