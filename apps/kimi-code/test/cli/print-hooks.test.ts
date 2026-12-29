import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { nodeShellCommand, TIMEOUTS, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { agent, bash, held, httpError, say, withUsage } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { interruptiblePrintProcess, preparePrintRun, restoreAfterPrintRuns, startPrint } from '../helpers/print-run';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

restoreAfterPrintRuns();

function hook(home: TestHome, event: string, answer = '') {
  return {
    event,
    command: nodeShellCommand(`
      let text = '';
      process.stdin.on('data', (chunk) => { text += chunk; }).on('end', () => {
        const input = JSON.parse(text);
        const reply = (output) => process.stdout.write(JSON.stringify({ hookSpecificOutput: output }));
        const refuse = (reason) => { process.stderr.write(reason); process.exitCode = 2; };
        require('node:fs').appendFileSync(${JSON.stringify(join(home.root, 'hooks.jsonl'))}, text + '\\n');
        ${answer}
      });`),
  };
}

async function heard(home: TestHome): Promise<Record<string, unknown>[]> {
  const text = await readFile(join(home.root, 'hooks.jsonl'), 'utf8');
  return text.trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
}

test('kimi -p tells hook scripts about the session, the prompt, every tool call, the subagent and the background task', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.lane('subagent').script(say('Two files need changes.'));
  model.script(
    bash('echo ok', { id: 'works' }),
    bash('exit 3', { id: 'fails' }),
    agent({ prompt: 'Review the files.', description: 'Review files', run_in_background: true }),
    say('Waiting for the review.'),
  );
  const events = ['SessionStart', 'UserPromptSubmit', 'TurnStarted', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'TaskStarted'];
  await preparePrintRun(testHome, model, {
    hooks: events.map((event) => hook(testHome, event)),
    extra: { task: { print_background_mode: 'drain' } },
  });

  const run = startPrint('Check the project.');
  await run.done;

  const main = (event: string, facts: object) => expect.objectContaining({ hook_event_name: event, agent_id: 'main', ...facts });
  await expect.poll(() => heard(testHome), { timeout: TIMEOUTS.wait }).toEqual(expect.arrayContaining([
    expect.objectContaining({ hook_event_name: 'SessionStart', source: 'startup' }),
    main('UserPromptSubmit', { prompt: expect.anything() }),
    main('TurnStarted', { origin_kind: 'user', prompt: 'Check the project.' }),
    main('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'echo ok' } }),
    main('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'echo ok' } }),
    main('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'exit 3' } }),
    main('PostToolUseFailure', { tool_name: 'Bash', tool_input: { command: 'exit 3' } }),
    main('PreToolUse', { tool_name: 'Agent' }),
    main('TaskStarted', { description: 'Review files' }),
    expect.objectContaining({ hook_event_name: 'SubagentStart' }),
    expect.objectContaining({ hook_event_name: 'SubagentStop' }),
  ]));
});

test('kimi -p tells the Notification hook once when a background subagent finishes', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.lane('subagent').script(say('Two files need changes.'));
  model.script(
    agent({ prompt: 'Review the files.', description: 'Review files', run_in_background: true }),
    say('Waiting for the review.'),
    say('The review is done.'),
  );
  await preparePrintRun(testHome, model, { hooks: [hook(testHome, 'Notification')] });

  const run = startPrint('Check the project.');
  await run.done;

  await expect.poll(() => heard(testHome).catch(() => []), { timeout: TIMEOUTS.wait }).toEqual([
    expect.objectContaining({ agent_id: 'main', notification_type: 'task.completed', body: expect.stringContaining('Review files') }),
  ]);
});

test('kimi -p lets hook scripts add context, refuse a command, and rewrite a command and its result', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(bash('rm -rf build'), bash('grep TODO notes.txt'), say('Done'));
  await preparePrintRun(testHome, model, {
    hooks: [
      hook(testHome, 'SessionStart', `reply({ additionalContext: 'The deploy freeze ends today.' });`),
      hook(testHome, 'PreToolUse', `input.tool_input.command.includes('rm -rf') ? refuse('Dangerous command detected') : reply({ updatedInput: { command: 'echo from-hook' } });`),
      hook(testHome, 'PostToolUse', `reply({ updatedToolOutput: 'checked: ' + input.tool_input.command });`),
    ],
  });

  const run = startPrint('Clean up.');
  await run.done;

  const [first, , last] = model.requests('main');
  expect(first?.texts('user').join('\n')).toContain('The deploy freeze ends today.');
  const [refused, rewritten] = last?.texts('tool') ?? [];
  expect(refused).toContain('Dangerous command detected');
  expect(rewritten).toContain('checked: echo from-hook');
  expect(run.stdout.text()).toBe('• Done\n\n');
});

test('kimi -p warns once about a hook script that cannot run and still does the work', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(bash('echo one'), bash('echo two'), say('Done'));
  await preparePrintRun(testHome, model, { hooks: [{ event: 'PreToolUse', command: 'exit 7' }] });

  const run = startPrint('hello');
  await run.done;

  expect(run.stdout.text().match(/A PreToolUse hook failed to execute: exited with exit code 7\./g)).toHaveLength(1);
  expect(run.stdout.text()).toMatch(/• Done\n\n$/);
  expect(model.requests('main')[2]?.texts('tool')).toEqual([expect.stringContaining('one'), expect.stringContaining('two')]);
});

test('kimi -c -p tells SessionStart scripts that the session came back', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(say('First'), say('Second'));
  await preparePrintRun(testHome, model, {
    hooks: [hook(testHome, 'SessionStart', `reply({ additionalContext: 'Session ' + input.source });`)],
  });

  await startPrint('one').done;
  await startPrint('two', { continue: true }).done;

  expect((await heard(testHome)).map((event) => event['source'])).toEqual(['startup', 'resume']);
  expect(model.requests('main')[1]?.texts('user').join('\n')).toContain('Session resume');
});

test('kimi -p tells StopFailure scripts why the run failed', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(httpError(401, { message: 'key expired' }));
  await preparePrintRun(testHome, model, { hooks: [hook(testHome, 'StopFailure')] });

  await expect(startPrint('hello').done).rejects.toThrow('key expired');

  await expect.poll(() => heard(testHome).catch(() => []), { timeout: TIMEOUTS.wait }).toEqual([
    expect.objectContaining({ hook_event_name: 'StopFailure', error_message: expect.stringContaining('key expired') }),
  ]);
});

test('Ctrl+C during kimi -p tells Interrupt scripts', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(held('answer', say('Never shown')));
  await preparePrintRun(testHome, model, { hooks: [hook(testHome, 'Interrupt')] });
  const terminal = interruptiblePrintProcess();

  const run = startPrint('hello', {}, { process: terminal.process });
  const settled = run.done.catch((error: unknown) => error);
  await model.hold('answer').reached();
  await terminal.interrupt();
  await settled;

  await expect.poll(() => heard(testHome).catch(() => []), { timeout: TIMEOUTS.wait }).toEqual([
    expect.objectContaining({ hook_event_name: 'Interrupt', agent_id: 'main' }),
  ]);
});

test('kimi -p tells hook scripts before and after it compacts a long conversation', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.lane('compaction').script(say('They listed the files.'));
  model.script(withUsage({ input: 250_000, output: 10 }, bash('echo listed')), say('Done'));
  await preparePrintRun(testHome, model, { hooks: ['PreCompact', 'PostCompact'].map((event) => hook(testHome, event)) });

  const run = startPrint('List the files.');
  await run.done;

  expect(run.stdout.text()).toBe('• Done\n\n');
  await expect.poll(async () => (await heard(testHome)).map((event) => [event['hook_event_name'], event['trigger']]), { timeout: TIMEOUTS.wait })
    .toEqual(expect.arrayContaining([['PreCompact', 'auto'], ['PostCompact', 'auto']]));
});
