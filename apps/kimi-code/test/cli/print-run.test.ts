import { access, mkdir, rmdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { createGitRepository, slashPathOf, TIMEOUTS, type TestHome } from '@moonshot-ai/testkit/fixtures';
import {
  agent,
  bash,
  batch,
  call,
  disconnect,
  finishWith,
  held,
  httpError,
  paced,
  say,
  think,
  updateGoal,
} from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base, vi } from 'vitest';

import { DEFAULT_LOCALE, setLocale } from '#/tui/i18n';

import { interruptiblePrintProcess, preparePrintRun, printRecords, restoreAfterPrintRuns, startPrint } from '../helpers/print-run';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

const FILTERED = 'Provider safety policy blocked the response.';

restoreAfterPrintRuns();

function hook(event: string, script: string) {
  return { event, command: `"${process.execPath}" -e "${script}"` };
}

test('kimi -p wraps replies to the terminal width, indents their lines, and keeps thinking and tool output on stderr', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(
    think(['weigh the ', 'options'], batch(say(['First line\n', '\nsecond paragraph']), bash('echo tool-output'))),
    think('done', say('a\tb')),
  );
  await preparePrintRun(testHome, model);

  const run = startPrint('hello', {}, { columns: 14 });
  await run.done;

  expect(run.stdout.text()).toBe('• First line\n\n  second parag\n  raph\n\n• a\tb\n\n');
  expect(run.stderr.text()).toMatch(
    /^kimi version 1\.2\.3-test\n• weigh the op\n {2}tions\n\ntool-output\n• done\n\nTo resume this session: kimi -r \S+\n$/,
  );
  expect(process.exitCode).toBeUndefined();
});

test('kimi -p --continue reports a missing saved directory in the configured language only on stderr', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(say('Ready'), say('Continued'));
  await preparePrintRun(testHome, model);
  const directory = join(testHome.root, '研究, 归档');
  await mkdir(directory);
  await startPrint('one', { addDirs: [directory] }).done;
  await rmdir(directory);
  await writeFile(join(testHome.dataDir, 'tui.toml'), 'language = "zh"\n');
  onTestFinished(() => setLocale(DEFAULT_LOCALE));

  const run = startPrint('two', { continue: true, outputFormat: 'stream-json' });
  await run.done;

  expect(run.stderr.text()).toContain('警告：已跳过无法访问的附加目录');
  expect(run.stderr.text()).toContain(`当前会话：${slashPathOf(directory)}`);
  expect(run.stderr.text().split('研究, 归档')).toHaveLength(2);
  expect(run.stderr.text()).toContain('下次恢复会话时会重试');
  expect(printRecords(run.stdout.text())).toContainEqual({ role: 'assistant', content: 'Continued' });
});

test('kimi -p stream-json drops the part of a reply that a lost connection cut off and reports the retry instead', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(
    held('cut', disconnect(batch(say('half a rep'), bash('echo never', { id: 'lost-call' }))), 1),
    batch(say('whole reply'), bash('echo once', { id: 'kept-call', argumentChunks: 4 })),
    say('Done'),
  );
  await preparePrintRun(testHome, model);

  const run = startPrint('hello', { outputFormat: 'stream-json' });
  await model.hold('cut').reached();
  model.hold('cut').release();
  await run.done;

  expect(printRecords(run.stdout.text())).toEqual([
    { role: 'meta', type: 'system.version', version: '1.2.3-test' },
    {
      role: 'meta',
      type: 'turn.step.retrying',
      failed_attempt: 1,
      next_attempt: 2,
      max_attempts: expect.any(Number),
      delay_ms: expect.any(Number),
      error_name: 'connection',
      error_message: expect.any(String),
    },
    {
      role: 'assistant',
      content: 'whole reply',
      tool_calls: [{ type: 'function', id: 'kept-call', function: { name: 'Bash', arguments: '{"command":"echo once"}' } }],
    },
    { role: 'tool', tool_call_id: 'kept-call', content: 'once\n' },
    { role: 'assistant', content: 'Done' },
    {
      role: 'meta',
      type: 'session.resume_hint',
      session_id: expect.any(String),
      command: expect.stringMatching(/^kimi -r \S+$/),
      content: expect.stringMatching(/^To resume this session: kimi -r \S+$/),
    },
  ]);
});

test('kimi -p says on stderr that it tries again and why, and keeps the reply on stdout as it was', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(httpError(503, { message: 'The example service is not ready yet.' }), think('Think first.', say('Answer')));
  await preparePrintRun(testHome, model);

  const run = startPrint('hello');
  await run.done;

  expect(run.stdout.text()).toBe('• Answer\n\n');
  expect(run.stderr.text()).toMatch(/^kimi version \S+\nRetrying \(2\/\d+\) · \S+ · in \ds · 503 · [^\n]*The example service is not ready yet\.\n• Think first\.\n\nTo resume this session: [^\n]+\n$/);
});

test('kimi -p adds no blank paragraph when a retry happens before the reply starts', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(held('cut', disconnect(say('never sent')), 0), say('whole reply'));
  await preparePrintRun(testHome, model);

  const run = startPrint('hello');
  await model.hold('cut').reached();
  expect(run.stdout.text()).toBe('');
  model.hold('cut').release();
  await run.done;

  expect(run.stdout.text()).toBe('• whole reply\n\n');
});

test('kimi -p stream-json emits only the retried full reply and never the cut-off draft', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(held('cut', disconnect(say('half a rep')), 1), say('whole reply'));
  await preparePrintRun(testHome, model);

  const run = startPrint('hello', { outputFormat: 'stream-json' });
  await model.hold('cut').reached();
  model.hold('cut').release();
  await run.done;

  expect(printRecords(run.stdout.text()).filter((row) => row['role'] === 'assistant')).toEqual([
    { role: 'assistant', content: 'whole reply' },
  ]);
});
test.for([
  {
    outputFormat: 'text',
    expected: '• UserPromptSubmit hook\n\n  use tabs\n\n• Answer\n\n',
  },
  {
    outputFormat: 'stream-json',
    expected: [
      { role: 'assistant', content: 'UserPromptSubmit hook\n\nuse tabs' },
      { role: 'assistant', content: 'Answer' },
    ],
  },
] as const)('kimi -p shows what a prompt hook added before the reply (output format: $outputFormat)', { timeout: TIMEOUTS.server }, async ({ outputFormat, expected }, { model, testHome }) => {
  model.script(say('Answer'));
  await preparePrintRun(testHome, model, { hooks: [hook('UserPromptSubmit', "process.stdout.write('  use tabs  ')")] });

  const run = startPrint('hello', { outputFormat });
  await run.done;

  const shown = outputFormat === 'text' ? run.stdout.text() : printRecords(run.stdout.text()).filter((row) => row['role'] === 'assistant');
  expect(shown).toEqual(expected);
  expect(model.requests('main')[0]?.texts('user').join('\n')).toContain('use tabs');
});

test('kimi -p starts the retried reply on a line of its own after the part that a lost connection cut off', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(held('cut', disconnect(say('half a rep')), 1), say('whole reply'));
  await preparePrintRun(testHome, model);

  const run = startPrint('hello');
  await model.hold('cut').reached();
  await vi.waitFor(() => expect(run.stdout.text()).toContain('half a rep'), { timeout: TIMEOUTS.wait });
  model.hold('cut').release();
  await run.done;

  expect(run.stdout.text()).toBe('• half a rep\n\n• whole reply\n\n');
});

test('kimi -p shows the reason of a hook that blocks the prompt, asks the model nothing and fails without a resume hint', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  await preparePrintRun(testHome, model, { hooks: [hook('UserPromptSubmit', "process.stderr.write('mentions a secret'); process.exit(2)")] });

  const run = startPrint('hello');

  await expect(run.done).rejects.toThrow('Prompt hook blocked the request.');
  expect(run.stdout.text()).toBe('• UserPromptSubmit hook blocked\n\n  mentions a secret\n\n');
  expect(run.stderr.text()).toBe('kimi version 1.2.3-test\n');
  expect(model.requests()).toEqual([]);
});

test.for([
  { status: 'complete', result: 'success', code: undefined },
  { status: 'blocked', result: 'exit code 3', code: 3 },
] as const)('kimi -p "/goal …" ends a $status goal with a one-line summary on stderr and $result', { timeout: TIMEOUTS.server }, async ({ status, code }, { model, testHome }) => {
  model.script(updateGoal(status), say('Explanation'));
  await preparePrintRun(testHome, model);

  const run = startPrint('/goal Ship the release');
  await run.done;

  expect(process.exitCode).toBe(code);
  expect(run.stdout.text()).toBe('• Explanation\n\n');
  expect(run.stderr.text()).toMatch(new RegExp(`\\nGoal \\[${status}\\] \\(turns: 1, tokens: \\d+\\)\\nTo resume this session: `));
  expect(model.requests('main')[0]?.userTextsSinceReply).toEqual(['Ship the release']);
});

test.for([
  { outputFormat: 'text' },
  { outputFormat: 'stream-json' },
] as const)('kimi -p keeps working on an unfinished goal and names the reason when the provider stops it (output format: $outputFormat)', { timeout: TIMEOUTS.server }, async ({ outputFormat }, { model, testHome }) => {
  model.script(say('First part'), httpError(401, { message: 'key expired' }));
  await preparePrintRun(testHome, model);

  const run = startPrint('/goal Ship the release', { outputFormat });

  await expect(run.done).rejects.toThrow('provider.auth_error: key expired');
  expect(process.exitCode).toBe(6);
  expect(model.requests('main')).toHaveLength(2);
  const reported = outputFormat === 'text'
    ? run.stderr.text().split('\n').at(-2)
    : JSON.stringify(printRecords(run.stdout.text()).at(-1));
  expect(reported).toMatch(outputFormat === 'text' ? /^Goal \[paused\]: .*key expired \(turns: 2, tokens: \d+\)$/ : /^\{"type":"goal\.summary",.*"status":"paused","reason":"[^"]*key expired","turnsUsed":2,/);
});

test('kimi -p leaves the exit code to the error when a hook blocks the goal prompt', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  await preparePrintRun(testHome, model, { hooks: [hook('UserPromptSubmit', "process.stderr.write('mentions a secret'); process.exit(2)")] });

  const run = startPrint('/goal Ship the release');

  await expect(run.done).rejects.toThrow('Prompt hook blocked the request.');
  expect(process.exitCode).toBeUndefined();
});

test('kimi -p does not report success for a goal that is still unfinished at print_wait_ceiling_s', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(say('First part'), held('second', say('Never shown')));
  await preparePrintRun(testHome, model, { extra: { task: { print_wait_ceiling_s: 1 } } });

  const run = startPrint('/goal Ship the release');
  await run.done;

  expect(process.exitCode).toBe(6);
  expect(run.stderr.text()).toContain('wait ceiling reached (1s), finishing');
  expect(run.stderr.text()).toContain('Goal [active]');
});

test('kimi -p fails with the safety policy message when the provider filters the reply', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(finishWith('filtered', think('How to say it?', say('Partial'))));
  await preparePrintRun(testHome, model);

  const run = startPrint('hello');

  await expect(run.done).rejects.toThrow(FILTERED);
  expect(run.stdout.text()).toBe('• Partial\n\n');
  expect(run.stderr.text()).toBe('kimi version 1.2.3-test\n• How to say it?\n\n');
});

test('kimi -p fails when the follow-up turn for a finished background agent is filtered', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.lane('subagent').script(say('Two files need changes.'));
  model.script(
    agent({ prompt: 'Review the files.', description: 'Review files', run_in_background: true }),
    say('Waiting for the review.'),
    finishWith('filtered', say('Partial')),
  );
  await preparePrintRun(testHome, model);

  const run = startPrint('hello');

  await expect(run.done).rejects.toThrow(FILTERED);
  expect(model.requests('main')[2]?.userTextsSinceReply.join('\n')).toContain('Two files need changes.');
  expect(run.stdout.text()).toBe('• Waiting for the review.\n\n• Partial\n\n');
  expect(run.stderr.text()).not.toContain('To resume this session');
});

test('kimi -p in drain mode waits for a background agent and then exits without another turn', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.lane('subagent').script(held('review', say('Two files need changes.')));
  model.script(
    agent({ prompt: 'Review the files.', description: 'Review files', run_in_background: true }),
    say('Waiting for the review.'),
  );
  await preparePrintRun(testHome, model, { extra: { task: { print_background_mode: 'drain' } } });
  let finished = false;

  const run = startPrint('hello');
  const done = run.done.then(() => { finished = true; });
  await model.hold('review').reached();
  await vi.waitFor(() => {
    expect(run.stdout.text()).toContain('Waiting for the review.');
  });
  expect(finished).toBe(false);
  expect(run.stderr.text()).not.toContain('To resume this session');
  model.hold('review').release();
  await done;

  expect(model.requests('subagent')[0]?.state).toBe('finished');
  expect(model.requests('main')).toHaveLength(2);
  expect(run.stderr.text()).toContain('To resume this session');
});

test('kimi -p in drain mode stops waiting at print_wait_ceiling_s and stops the background agent', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.lane('subagent').script(held('review', say('Never delivered.')));
  model.script(
    agent({ prompt: 'Review the files.', description: 'Review files', run_in_background: true }),
    say('Waiting for the review.'),
  );
  await preparePrintRun(testHome, model, { extra: { task: { print_background_mode: 'drain', print_wait_ceiling_s: 1 } } });

  const run = startPrint('hello');
  await run.done;

  expect(run.stdout.text()).toBe('• Waiting for the review.\n\n');
  expect(model.requests('main')).toHaveLength(2);
  expect(model.requests('subagent')[0]?.state).toBe('aborted');
});

test('Ctrl+C during kimi -p stops the request, exits 130 and leaves the prompt in the session that -c continues', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(held('answer', say('Never shown')), say('Continued'));
  await preparePrintRun(testHome, model);
  const terminal = interruptiblePrintProcess();

  const run = startPrint('Remember the first question.', {}, { process: terminal.process });
  const settled = run.done.catch((error: unknown) => error);
  await model.hold('answer').reached();
  await terminal.interrupt();
  await settled;

  expect(terminal.exit).toHaveBeenCalledExactlyOnceWith(130);
  expect(terminal.listeners.size).toBe(0);
  expect(model.requests('main')[0]?.state).toBe('aborted');
  expect(run.stdout.text()).toBe('');

  const next = startPrint('And the second?', { continue: true });
  await next.done;
  expect(next.stdout.text()).toBe('• Continued\n\n');
  expect(model.requests('main')[1]?.texts('user').join('\n')).toContain('Remember the first question.');
});

test('kimi -p -w started in a folder the commit does not have runs at the worktree root and says so', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  model.script(bash('pwd', { id: 'where' }), say('Done'));
  const repo = await createGitRepository(testHome.workspace, { files: { 'README.md': 'hello\n' } });
  const draft = join(repo, 'packages', 'draft');
  await mkdir(draft, { recursive: true });
  await writeFile(join(draft, 'note.txt'), 'not committed\n');
  await preparePrintRun(testHome, model, {}, draft);

  const run = startPrint('hello', { worktree: 'fix-auth' });
  await run.done;

  const lines = run.stderr.text().split('\n');
  expect(lines).toContain(`packages/draft doesn't exist at this commit, so the session starts at the worktree root.`);
  const path = lines.find((line) => line.startsWith('Worktree: '))?.replace(/^Worktree: (.*) \(.*\)$/, '$1') ?? '';
  expect(slashPathOf(path)).toMatch(/\/fix-auth$/);
  expect(model.requests('main')[1]?.texts('tool').join('\n').trimEnd()).toMatch(/\/fix-auth$/);
  expect(run.stdout.text()).toBe('• Done\n\n');
});

test.for([
  {
    problem: 'no model is configured',
    config: { defaultModel: undefined },
    options: {},
    error: 'No model configured. Run `kimi` and use /login to sign in, then retry; or set default_model in config.toml.',
  },
  {
    problem: 'the agent file does not exist',
    config: {},
    options: { agentFiles: ['missing-agent.md'] },
    error: 'Failed to read agent file "',
  },
])('kimi -p says why it cannot start and asks the model nothing when $problem', { timeout: TIMEOUTS.server }, async ({ config, options, error }, { model, testHome }) => {
  await preparePrintRun(testHome, model, config);

  const run = startPrint('hello', options);

  await expect(run.done).rejects.toThrow(error);
  expect(run.stdout.text()).toBe('');
  expect(model.requests()).toEqual([]);
});

const asked = (id: string, name: string, args: Record<string, unknown>) => ({ type: 'function', id, function: { name, arguments: JSON.stringify(args) } });
const BUILD = { command: 'while [ ! -f release.go ]; do sleep 0.1; done; echo built | tee built.txt', description: 'Build', run_in_background: true, timeout: 30 };
const BUILD_CALL = { role: 'assistant', tool_calls: [asked('build', 'Bash', BUILD)] };
const BUILD_RESULT = { role: 'tool', tool_call_id: 'build', content: 'built\n' };

async function finishBuild(home: TestHome): Promise<void> {
  await writeFile(join(home.workspace, 'release.go'), '');
  await vi.waitFor(() => access(join(home.workspace, 'built.txt')), { timeout: TIMEOUTS.wait });
}

test('kimi -p stream-json records every call of a reply once, also those that wait for an earlier one', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  const write = (id: string) => call('Write', { path: 'a.txt', content: id }, { id });
  model.script(batch(say('Writing three times.'), write('one'), write('two'), write('three')), say('Done'));
  await preparePrintRun(testHome, model);

  const run = startPrint('hello', { outputFormat: 'stream-json' });
  await run.done;

  const result = (id: string) => ({ role: 'tool', tool_call_id: id, content: expect.stringContaining('a.txt') });
  expect(printRecords(run.stdout.text()).slice(1, -1)).toEqual([
    { role: 'assistant', content: 'Writing three times.', tool_calls: ['one', 'two', 'three'].map((id) => asked(id, 'Write', { path: 'a.txt', content: id })) },
    result('one'),
    result('two'),
    result('three'),
    { role: 'assistant', content: 'Done' },
  ]);
});

test.for([
  {
    writes: 'its answer',
    reply: say(['The build ', 'is running ', 'and the tests ', 'are next.']),
    records: [{ role: 'assistant', content: 'The build is running and the tests are next.' }, BUILD_RESULT],
  },
  {
    writes: 'the next call',
    reply: bash('echo tested', { id: 'tests', argumentChunks: 4 }),
    records: [
      { role: 'assistant', tool_calls: [asked('tests', 'Bash', { command: 'echo tested' })] },
      BUILD_RESULT,
      { role: 'tool', tool_call_id: 'tests', content: 'tested\n' },
    ],
  },
  {
    writes: 'a reply that is cut off and asked for again',
    reply: disconnect(say(['The build ', 'is running ', 'and the tests ', 'are next.'])),
    again: [say('The tests are next.')],
    records: [
      BUILD_RESULT,
      expect.objectContaining({ role: 'meta', type: 'turn.step.retrying', failed_attempt: 1 }),
      { role: 'assistant', content: 'The tests are next.' },
    ],
  },
])('kimi -p stream-json keeps every reply and result whole when a background command ends while the model writes $writes', { timeout: TIMEOUTS.server }, async ({ reply, again = [], records }, { model, testHome }) => {
  model.script(bash(BUILD, { id: 'build' }), held('writing', paced(300, reply), 2), ...again, say('All done.'));
  await preparePrintRun(testHome, model);

  const run = startPrint('hello', { outputFormat: 'stream-json' });
  await model.hold('writing').reached();
  await finishBuild(testHome);
  model.hold('writing').release();
  await run.done;

  expect(printRecords(run.stdout.text()).slice(1, -1)).toEqual([BUILD_CALL, ...records, { role: 'assistant', content: 'All done.' }]);
});

test('kimi -p stream-json shows the result of a background command while a later command still runs', { timeout: TIMEOUTS.server }, async ({ model, testHome }) => {
  const check = { command: 'touch checking.txt; while [ ! -f checked.go ]; do sleep 0.1; done; echo checked' };
  model.script(bash(BUILD, { id: 'build' }), bash(check, { id: 'check' }), say('All done.'));
  await preparePrintRun(testHome, model);

  const run = startPrint('hello', { outputFormat: 'stream-json' });
  await vi.waitFor(() => access(join(testHome.workspace, 'checking.txt')), { timeout: TIMEOUTS.wait });
  await finishBuild(testHome);
  await vi.waitFor(() => expect(printRecords(run.stdout.text()).slice(1)).toEqual([
    BUILD_CALL,
    { role: 'assistant', tool_calls: [asked('check', 'Bash', check)] },
    BUILD_RESULT,
  ]), { timeout: TIMEOUTS.wait });
  await writeFile(join(testHome.workspace, 'checked.go'), '');
  await run.done;

  expect(printRecords(run.stdout.text()).slice(4, -1)).toEqual([{ role: 'tool', tool_call_id: 'check', content: 'checked\n' }, { role: 'assistant', content: 'All done.' }]);
});
