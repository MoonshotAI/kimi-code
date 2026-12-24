import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { deferred, nodeShellCommand, removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { agent as subagent, bash, finishWith, held, httpError, say, withUsage, type Step } from '@moonshot-ai/testkit/model';
import { join, normalize } from 'pathe';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { HostProcessService, IAgentFullCompactionService, IAgentLoopService, IConfigService, IPluginService } from '#/index';

import { createCommandRunner, execEnvServices, openTestAgent, useTestkitModel, type TestAgentContext } from '../../harness';

interface Hook {
  readonly event: string;
  readonly command: string;
  readonly matcher?: string;
}

type Note = Readonly<Record<string, unknown>>;

const model = useTestkitModel();
const WAIT = { timeout: 5_000, interval: 5 };
const host = new HostProcessService();
let session: TestAgentContext;
let dir: string;
/** Commands the Bash tool ran. */
let commands: string[];
let build: ReturnType<typeof deferred<number>>;
let started: number;
let running: Set<number>;

beforeEach(async () => {
  dir = normalize(await mkdtemp(join(await realpath(tmpdir()), 'hooks-')));
});

afterEach(async () => {
  await use([]);
  await session.dispose();
  await removeDirectory(dir);
});

/** A script that notes what it was told and then answers. */
function hook(event: string, answer = '', matcher?: string): Hook {
  const command = nodeShellCommand(`
    let text = '';
    process.stdin.on('data', (chunk) => { text += chunk; }).on('end', () => {
      const fs = require('node:fs');
      const input = JSON.parse(text);
      const note = ${JSON.stringify(dir)} + '/' + process.env.HOOK_RUN;
      fs.writeFileSync(note, JSON.stringify({ ...input, ran_in: process.cwd() }));
      fs.renameSync(note, note + '.json');
      const refuse = (reason) => { process.stderr.write(reason); process.exitCode = 2; };
      const print = (output) => process.stdout.write(typeof output === 'string' ? output : JSON.stringify(output));
      const hang = () => setInterval(() => {}, 1_000);
      ${answer}
    });`);
  return matcher === undefined ? { event, command } : { event, command, matcher };
}

const use = (hooks: readonly Hook[]) => session.get(IConfigService).replace('hooks', hooks);

/** Hook scripts really run; commands of the Bash tool only pretend to. */
async function open(hooks: readonly Hook[], permission: 'auto' | 'manual' = 'auto'): Promise<void> {
  commands = [];
  build = deferred<number>();
  started = 0;
  running = new Set();
  const pretend = createCommandRunner('the command ran');
  session = await openTestAgent(
    execEnvServices({
      processRunner: {
        ...pretend,
        spawn: async (command, args, options) => {
          if (options?.shell !== true) {
            commands.push(args!.at(-1)!.split(' && ').at(-1)!);
            const result = await pretend.spawn(command, args, options);
            return commands.at(-1) === 'make' ? { ...result, wait: () => build.promise } : result;
          }
          const run = started;
          started += 1;
          running.add(run);
          const script = await host.spawn(command, args, { ...options, env: { ...options.env, HOOK_RUN: String(run) } });
          void script.wait().finally(() => running.delete(run));
          return script;
        },
      },
    }),
    { cwd: dir, initialConfig: { hooks, loopControl: { maxAttemptsPerStep: 1 } } },
    { model: model() },
  );
  await session.rpc.setPermission({ mode: permission });
}

/** What the scripts were told, in the order they were started, once this many have been started and have ended. */
async function notes(count: number): Promise<Note[]> {
  await vi.waitFor(() => { expect({ started, running: running.size }).toEqual({ started: count, running: 0 }); }, WAIT);
  const files = (await readdir(dir)).filter((name) => name.endsWith('.json')).toSorted((one, other) => Number.parseInt(one, 10) - Number.parseInt(other, 10));
  return Promise.all(files.map(async (name) => {
    const note = JSON.parse(await readFile(join(dir, name), 'utf8')) as { readonly cwd: string; readonly ran_in: string };
    return { ...note, cwd: normalize(note.cwd), ran_in: normalize(note.ran_in) };
  }));
}

const names = (list: readonly Note[]) => list.map((note) => note['hook_event_name']);
const only = (list: readonly Note[], ...events: string[]) => list.filter((note) => events.includes(String(note['hook_event_name'])));
/** What every script of the agent is told. */
const told = (event: string, title: string, agentId = 'main') => ({
  hook_event_name: event, session_id: 'test-session', session_title: title, client_type: 'test_platform', cwd: dir, ran_in: dir, agent_id: agentId,
});

/** Waits until the script that was started as this number is at work. */
const atWork = (run: number) => vi.waitFor(async () => { expect(await readdir(dir)).toContain(`${run}.json`); }, WAIT);

const settled = () => session.get(IAgentLoopService).settled();
const send = (text: string) => session.rpc.prompt({ input: [{ type: 'text', text }] });

async function ask(text: string, ...steps: Step[]): Promise<void> {
  if (steps.length > 0) model().script(...steps);
  await send(text);
  await settled();
}

const asked = () => model().requests('main').map(({ userTextsSinceReply }) => userTextsSinceReply);
const results = () => model().requests('main').at(-1)!.texts('tool');
/** What people see about hooks. */
const shown = () => (session.allEvents as readonly { event: string; args: unknown }[])
  .filter(({ event }) => event === 'hook.result')
  .map(({ args }) => { const { hookEvent, content, blocked } = args as Record<string, unknown>; return [hookEvent, content, blocked === true]; });

it('scripts refuse or rewrite a tool call before anyone is asked, and hear what was allowed, what ran and what failed', async () => {
  await open([
    hook('PreToolUse', `if (/rm -rf/.test(input.tool_input.command)) refuse('Deleting is not allowed.');`, '^Bash$'),
    hook('PreToolUse', `
      const { command } = input.tool_input;
      if (/force/.test(command)) print({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'Never force.' } });
      if (/publish/.test(command)) print({ hookSpecificOutput: { updatedInput: { command: command + ' --dry-run' } } });
      if (/deploy/.test(command)) hang();`, 'Bash|Write'),
    hook('PreToolUse', `refuse('Only Write is refused here.');`, 'Write'),
    hook('PostToolUse', `print({ hookSpecificOutput: { updatedToolOutput: 'Checked: ' + input.tool_output } });`),
    hook('PostToolUseFailure', `refuse('Too late.');`, 'Bash'),
    hook('PermissionRequest', `refuse('Too late.');`, 'Bash'),
    hook('PermissionResult', `refuse('Too late.');`, 'Bash'),
  ], 'manual');
  model().script(bash('rm -rf dist'), bash('git push --force'), bash('npm publish'), bash('git push'), bash('deploy'));
  await send('Publish it.');

  const publish = await session.takeApprovalRequest();
  expect(names(await notes(9))).toEqual(['PreToolUse', 'PreToolUse', 'PostToolUseFailure', 'PreToolUse', 'PreToolUse', 'PostToolUseFailure', 'PreToolUse', 'PreToolUse', 'PermissionRequest']);
  publish.respond({ decision: 'approved', selectedLabel: 'Approve once' });
  const push = await session.takeApprovalRequest();
  push.respond({ decision: 'rejected', feedback: 'Not yet.' });
  await Promise.all([atWork(16), atWork(17)]);
  await session.rpc.cancel({});
  await settled();
  const all = await notes(19);

  expect(commands).toEqual(['npm publish --dry-run']);
  expect(results()).toEqual([
    expect.stringContaining('Deleting is not allowed.'), expect.stringContaining('Never force.'),
    expect.stringMatching(/Checked: the command ran$/), expect.stringContaining('Not yet.'),
  ]);
  // The last script hears that the cancelled command failed; it is stopped too, sometimes before it can note anything.
  expect(names(all.slice(9, 18))).toEqual(['PermissionResult', 'PostToolUse', 'PreToolUse', 'PreToolUse', 'PermissionRequest', 'PermissionResult', 'PostToolUseFailure', 'PreToolUse', 'PreToolUse']);
  const about = (event: string, command: string) => ({ ...told(event, 'Publish it.'), tool_name: 'Bash', tool_input: { command }, tool_call_id: expect.any(String) });
  const failure = (command: string, message: string) => ({ ...about('PostToolUseFailure', command), error: { code: 'internal', message: expect.stringContaining(message), retryable: false } });
  const request = (event: string, command: string) => ({
    ...about(event, command), id: expect.any(String), turn_id: 0, action: `Running: ${command}`, display: expect.objectContaining({ kind: 'command', command }),
  });
  expect(all.slice(0, 3)).toEqual([about('PreToolUse', 'rm -rf dist'), about('PreToolUse', 'rm -rf dist'), failure('rm -rf dist', 'Deleting is not allowed.')]);
  expect(all[5]).toEqual(failure('git push --force', 'Never force.'));
  expect(all.slice(8, 11)).toEqual([
    request('PermissionRequest', 'npm publish --dry-run'),
    { ...request('PermissionResult', 'npm publish --dry-run'), decision: 'approved', selected_label: 'Approve once' },
    { ...about('PostToolUse', 'npm publish --dry-run'), tool_output: 'the command ran' },
  ]);
  expect(all.slice(13, 16)).toEqual([
    request('PermissionRequest', 'git push'),
    { ...request('PermissionResult', 'git push'), decision: 'rejected', feedback: 'Not yet.' },
    failure('git push', 'Not yet.'),
  ]);
  expect(all[9]!['id']).toBe(all[8]!['id']);
});

it('a script reads each message first: it can refuse it or add to it, and a failing script changes nothing', async () => {
  await open([
    hook('UserPromptSubmit', `refuse('Remove the password first.');`, 'password'),
    hook('UserPromptSubmit', `process.exitCode = 2;`, '^silently$'),
    hook('UserPromptSubmit', `print('On branch main.\\n');`, 'branch'),
    hook('UserPromptSubmit', `print({ message: 'Two files changed.', hookSpecificOutput: { additionalContext: 'The user is Ada.' } });`, 'branch'),
    hook('UserPromptSubmit', `print('Never mind this.'); process.exitCode = 1;`, 'branch|Thanks'),
    hook('UserPromptSubmit', `print('Half a note.'); hang();`, 'Slow'),
    hook('TurnStarted'), hook('Stop'), hook('StopFailure'), hook('Interrupt'),
  ]);
  await ask('My password is moon.');
  await ask('silently');
  expect(model().requests()).toHaveLength(0);
  await ask('Which branch?', say('main.'));
  await ask('Thanks.', say('Sure.'));
  await notes(10);
  await send('Slow question.');
  await atWork(10);
  await session.rpc.cancel({});
  await settled();
  await ask('Never mind.', say('Fine.'));

  const added = (text: string) => `<hook_result hook_event="UserPromptSubmit">\n${text}\n</hook_result>`;
  expect(asked()).toEqual([
    [`${added('On branch main.')}${added('The user is Ada.')}${added('Two files changed.')}Which branch?`],
    ['Thanks.'],
    ['Never mind.'],
  ]);
  expect(shown()).toEqual([
    ['UserPromptSubmit', 'Remove the password first.', true],
    ['UserPromptSubmit', 'Blocked by UserPromptSubmit hook', true],
    ['UserPromptSubmit', expect.stringMatching(/^A UserPromptSubmit hook failed to execute: exited with exit code 1\./), false],
    ['UserPromptSubmit', 'On branch main.', false],
    ['UserPromptSubmit', 'Two files changed.', false],
  ]);
  const all = await notes(13);
  const { session_title: _, ...first } = told('UserPromptSubmit', '');
  expect(all[0]).toEqual({ ...first, prompt: [{ type: 'text', text: 'My password is moon.' }], is_steer: false });
  expect(all.filter((note) => note['hook_event_name'] !== 'UserPromptSubmit').map((note) => [note['hook_event_name'], note['prompt'] ?? note['response_text']])).toEqual([
    ['TurnStarted', 'Which branch?'], ['Stop', 'main.'], ['TurnStarted', 'Thanks.'], ['Stop', 'Sure.'], ['TurnStarted', 'Never mind.'], ['Stop', 'Fine.'],
  ]);
});

it('a Stop script can ask for one more turn, and only an answer nobody interrupted or queued behind counts as a stop', async () => {
  await open([
    hook('UserPromptSubmit'), hook('UserPromptQueued', '', 'Two'), hook('TurnStarted', '', '^(user|system_trigger)$'),
    hook('Stop', `if (/draft/.test(input.response_text)) refuse('Write the tests first.');`),
    hook('StopFailure', '', '^APIStatusError$'), hook('Interrupt'),
  ]);
  await ask('Write it.', bash('ls'), withUsage({ input: 40, cacheRead: 100, output: 7 }, say('A draft.')), say('Another draft.'));
  await notes(5);
  await ask('Again.', finishWith('truncated', say('Final.')));
  await notes(8);
  await ask('Fail.', httpError(400, { message: 'Bad request.' }));
  await notes(11);
  await ask('Filter.', finishWith('filtered', say('Not allowed.')));
  await notes(13);
  model().script(held('long answer', say('A long answer.'), 1));
  await send('Stop me.');
  await model().hold('long answer').reached();
  await session.rpc.cancel({});
  await settled();
  await notes(16);
  model().script(held('one', say('One.')), say('Two.'));
  await send('One?');
  await model().hold('one').reached();
  const image = { type: 'image_url' as const, imageUrl: { url: 'data:image/png;base64,iVBORw0KGgo=' } };
  const two = await session.rpc.prompt({ input: [{ type: 'text', text: 'Two?' }, image] });
  model().hold('one').release();
  await settled();
  const all = await notes(22);

  expect(asked().slice(0, 3)).toEqual([['Write it.'], [], ['Write the tests first.']]);
  const title = 'Write it.';
  const text = (value: string) => ({ type: 'text', text: value });
  const submitted = (...prompt: unknown[]) => ({ ...told('UserPromptSubmit', title), prompt, is_steer: false });
  const turn = (id: number, prompt: string, origin: object = { origin_kind: 'user' }) => ({ ...told('TurnStarted', title), turn_id: id, prompt, ...origin });
  const stop = (id: number, step: number, answer: string, again = false) => ({
    ...told('Stop', title), turn_id: id, step, first_step_of_turn: step === 1, finish_reason: 'completed', usage: expect.any(Object), response_text: answer, transcript_path: null, stop_hook_active: again,
  });
  const { session_title: _, ...first } = submitted(text('Write it.'));
  expect(all).toEqual([
    first, turn(0, 'Write it.'), { ...stop(0, 2, 'A draft.'), usage: { inputOther: 40, output: 7, inputCacheRead: 100, inputCacheCreation: 0 } },
    turn(1, 'Write the tests first.', { origin_kind: 'system_trigger', origin_name: 'stop_hook' }), stop(1, 1, 'Another draft.', true),
    submitted(text('Again.')), turn(2, 'Again.'), { ...stop(2, 1, 'Final.'), finish_reason: 'truncated' },
    submitted(text('Fail.')), turn(3, 'Fail.'), { ...told('StopFailure', title), error_type: 'APIStatusError', error_message: 'Bad request.' },
    submitted(text('Filter.')), turn(4, 'Filter.'),
    submitted(text('Stop me.')), turn(5, 'Stop me.'), { ...told('Interrupt', title), turn_id: 5, reason: 'cancelled' },
    submitted(text('One?')), turn(6, 'One?'),
    { ...told('UserPromptQueued', title), prompt_id: two!.id, prompt: [text('Two?'), image], queue_length: 1 },
    submitted(text('Two?'), image), turn(7, 'Two?'), stop(7, 1, 'Two.'),
  ]);
});

it('scripts hear about compaction, and Stop waits until a compaction at the end of the turn is done', async () => {
  await open([
    hook('PreCompact', `if (fs.existsSync(${JSON.stringify(dir)} + '/slow')) hang();`, 'manual'), hook('PreCompact', `refuse('Never.');`, 'auto'), hook('PostCompact', '', 'manual'),
    hook('Stop', `if (/draft/.test(input.response_text)) print({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'Write the tests first.' } });`),
  ]);
  const compact = () => session.get(IAgentFullCompactionService).submitManual();
  await ask('Hello.', say('Hi.'));
  await notes(1);
  model().lane('compaction').script(say('They said hello.'), held('summary', say('They want tests.')));
  compact();
  await notes(3);
  model().script(held('answer', say('A draft.')), say('Tests written.'));
  await send('Write it.');
  await model().hold('answer').reached();
  compact();
  model().hold('answer').release();
  await model().hold('summary').reached();
  expect(names(await notes(4))).toEqual(['Stop', 'PreCompact', 'PostCompact', 'PreCompact']);
  model().hold('summary').release();
  await notes(7);
  model().lane('compaction').script(held('dropped summary', say('Never kept.'), 1), held('last summary', say('They thanked me.')));
  compact();
  await model().hold('dropped summary').reached();
  await session.rpc.cancelCompaction({});
  await notes(8);
  await writeFile(join(dir, 'slow'), '');
  compact();
  await atWork(8);
  await session.rpc.cancelCompaction({});
  await notes(9);
  await rm(join(dir, 'slow'));
  model().script(held('welcome', say('Welcome.')), say('Goodbye.'));
  await send('Thanks.');
  await model().hold('welcome').reached();
  compact();
  model().hold('welcome').release();
  await model().hold('last summary').reached();
  await send('Bye.');
  model().hold('last summary').release();
  const all = await notes(12);

  expect(asked()[2]!.at(-1)).toBe('Write the tests first.');
  expect(names(all)).toEqual(['Stop', 'PreCompact', 'PostCompact', 'PreCompact', 'PostCompact', 'Stop', 'Stop', 'PreCompact', 'PreCompact', 'PreCompact', 'PostCompact', 'Stop']);
  expect(all.slice(1, 3)).toEqual([
    { ...told('PreCompact', 'Hello.'), trigger: 'manual', token_count: expect.any(Number) },
    { ...told('PostCompact', 'Hello.'), trigger: 'manual', estimated_token_count: expect.any(Number) },
  ]);
  expect(only(all, 'Stop').map((note) => [note['turn_id'], note['response_text'], note['stop_hook_active']])).toEqual([
    [0, 'Hi.', false], [1, 'A draft.', false], [2, 'Tests written.', true], [4, 'Goodbye.', false],
  ]);
});

it('scripts hear which subagent did what, and which commands went to the background', async () => {
  await open([
    hook('SubagentStart', '', '^coder$'), hook('SubagentStart', `refuse('Never.');`, 'explore'), hook('SubagentStop', '', '^coder$'), hook('PreToolUse', 'process.exitCode = 1;'), hook('TaskStarted', '', 'process'), hook('TaskStarted', `refuse('Never.');`, 'question'),
    hook('TurnStarted'), hook('Stop'), hook('StopFailure'), hook('UserPromptSubmit'),
  ]);
  model().script(
    subagent({ description: 'Check a', prompt: 'Check a.ts.' }), subagent({ description: 'Check b', prompt: 'Check b.ts.' }),
    bash({ command: 'make', run_in_background: true, description: 'Build' }), say('All good.'),
  );
  model().lane('subagent').script(bash('cat a.ts'), say('No problems.'), httpError(400, { message: 'Bad request.' }));
  await ask('Check it.');
  await notes(15);
  model().script(say('Built.'));
  build.resolve(0);
  const all = await notes(17);

  const title = 'Check it.';
  const { agent_id: _, ...common } = told('', title);
  expect(only(all, 'SubagentStart', 'SubagentStop')).toEqual([
    { ...common, hook_event_name: 'SubagentStart', agent_name: 'coder', prompt: 'Check a.ts.' },
    { ...common, hook_event_name: 'SubagentStop', agent_name: 'coder', response: 'No problems.' },
    { ...common, hook_event_name: 'SubagentStart', agent_name: 'coder', prompt: 'Check b.ts.' },
  ]);
  expect(only(all, 'TaskStarted')).toEqual([{
    ...told('TaskStarted', title), task_id: expect.any(String), kind: 'process', description: 'Build', status: 'running', detached: true, started_at: expect.any(Number),
  }]);
  expect(shown()).toEqual([['PreToolUse', expect.stringContaining('exited with exit code 1'), false]]);
  const did = (agentId: string) => only(all.filter((note) => note['agent_id'] === agentId), 'UserPromptSubmit', 'TurnStarted', 'PreToolUse', 'Stop', 'StopFailure')
    .map((note) => [note['hook_event_name'], note['origin_name'] ?? note['origin_kind'] ?? note['tool_name'] ?? note['response_text'] ?? note['error_message']]);
  expect(only(all, 'Stop').map((note) => note['stop_hook_active'])).toEqual([false, false, false]);
  expect(did('main')).toEqual([
    ['UserPromptSubmit', undefined], ['TurnStarted', 'user'], ['PreToolUse', 'Agent'], ['PreToolUse', 'Agent'], ['PreToolUse', 'Bash'], ['Stop', 'All good.'],
    ['TurnStarted', 'task'], ['Stop', 'Built.'],
  ]);
  expect(did('agent-0')).toEqual([['TurnStarted', 'subagent'], ['PreToolUse', 'Bash'], ['Stop', 'No problems.']]);
  expect(did('agent-1')).toEqual([['TurnStarted', 'subagent'], ['StopFailure', 'Bad request.']]);
});

it('a rule just saved already applies to the next message, the next command and the end of the turn', async () => {
  await open([hook('Interrupt')]);
  const read = vi.spyOn(session.get(IPluginService), 'enabledHooks');
  let loading = deferred();
  /** Saves rules that are ready only when told to, and even then not before a program has run: the plugins are read again. */
  const save = async (...rules: Hook[]) => {
    loading = deferred();
    read.mockImplementationOnce(async () => {
      await loading.promise;
      await (await host.spawn(nodeShellCommand(''), [], { shell: true })).wait();
      return [];
    });
    await use(rules);
  };
  await save(hook('UserPromptSubmit', `refuse('Remove the password first.');`, 'password'));
  await send('My password is moon.');
  loading.resolve();
  await settled();
  expect(model().requests()).toHaveLength(0);

  model().script(held('answer', bash('rm -rf dist')), bash('make'), held('goodbye', say('Kept.')));
  await send('Clean up.');
  await model().hold('answer').reached();
  await save(hook('PreToolUse', `if (/rm/.test(input.tool_input.command)) refuse('Deleting is not allowed.');`));
  model().hold('answer').release();
  await session.once('agent.status.updated');
  loading.resolve();
  await vi.waitFor(() => { expect(commands).not.toEqual([]); }, WAIT);
  await save(hook('PostToolUse', `print({ hookSpecificOutput: { updatedToolOutput: 'Checked.' } });`));
  build.resolve(0);
  loading.resolve();
  await model().hold('goodbye').reached();
  expect(commands).toEqual(['make']);
  expect(results()).toEqual([expect.stringContaining('Deleting is not allowed.'), expect.stringMatching(/Checked\.$/)]);

  await save(hook('Stop'));
  model().hold('goodbye').release();
  await settled();
  loading.resolve();
  expect(names(await notes(5))).toEqual(['UserPromptSubmit', 'PreToolUse', 'PreToolUse', 'PostToolUse', 'Stop']);
});

it('each script that ran is written down with the turn it ran for, also one that ran after the turn ended, and a rule that matched nothing leaves no trace', async () => {
  const rules = [
    hook('UserPromptSubmit'), hook('TurnStarted'), hook('PreToolUse', '', '^Bash$'), hook('PreToolUse', `refuse('Never.');`, '^Write$'), hook('PostToolUse'),
    hook('Stop', `if (/draft/.test(input.response_text)) refuse('Write the tests first.');`),
  ];
  await open(rules);
  await ask('Write it.', bash('ls'), say('A draft.'), say('Tests written.'));
  await notes(7);

  const ran = (rule: Hook) => (rule.matcher === undefined ? { source: 'command', command: rule.command } : { source: 'command', command: rule.command, matcher: rule.matcher });
  const written = () => session.wire.readJournalChain()
    .filter((record) => record.type === 'hook.executed')
    .map((record) => [record['turnId'], record['hookEvent'], record['hooks']] as const)
    .toSorted((one, other) => Number(one[0]) - Number(other[0]) || String(one[1]).localeCompare(String(other[1])));
  await vi.waitFor(() => {
    expect(written()).toEqual([
      [0, 'PostToolUse', [ran(rules[4]!)]], [0, 'PreToolUse', [ran(rules[2]!)]], [0, 'Stop', [ran(rules[5]!)]], [0, 'TurnStarted', [ran(rules[1]!)]], [0, 'UserPromptSubmit', [ran(rules[0]!)]],
      [1, 'Stop', [ran(rules[5]!)]], [1, 'TurnStarted', [ran(rules[1]!)]],
    ]);
  }, WAIT);
  expect(session.wire.readJournalChain().filter((record) => record.type === 'hook.executed').every((record) => record['agentId'] === 'main')).toBe(true);
});
