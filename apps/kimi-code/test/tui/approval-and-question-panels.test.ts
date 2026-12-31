import { stripVTControlCharacters } from 'node:util';

import type {
  ApprovalHandler,
  ApprovalRequest,
  ApprovalResponse,
  QuestionHandler,
  QuestionRequest,
  QuestionResult,
} from '@moonshot-ai/kimi-code-sdk';
import { describe, expect, it, vi } from 'vitest';

import type { KimiTUI } from '#/tui/kimi-tui';

import { startLiveTui, type LiveTui } from '../helpers/live-tui';

const ENTER = '\r';
const ESC = '\u001B';
const CTRL_O = '\u000F';

interface AskingTui {
  readonly live: LiveTui;
  approve(request: Partial<ApprovalRequest>): Promise<ApprovalResponse>;
  ask(questions: QuestionRequest['questions']): Promise<QuestionResult>;
}

async function start(): Promise<AskingTui> {
  let approvals: ApprovalHandler | undefined;
  let questions: QuestionHandler | undefined;
  const live = await startLiveTui({
    setApprovalHandler: (handler: ApprovalHandler | undefined) => {
      approvals = handler;
    },
    setQuestionHandler: (handler: QuestionHandler | undefined) => {
      questions = handler;
    },
  });
  return {
    live,
    approve: async (request) => {
      if (approvals === undefined) throw new Error('nobody answers approvals');
      return approvals({
        toolCallId: 'call-1',
        toolName: 'mcp__docs__run',
        action: 'Run the docs tool',
        display: { kind: 'generic', summary: 'Run the docs tool' },
        ...request,
      });
    },
    ask: async (asked) => {
      if (questions === undefined) throw new Error('nobody answers questions');
      return questions({ toolCallId: 'call-1', questions: asked });
    },
  };
}

function panel(live: LiveTui): string {
  return live.state.editorContainer
    .render(100)
    .map((line) => stripVTControlCharacters(line).trimEnd())
    .join('\n');
}

function press(live: LiveTui, ...keys: string[]): void {
  for (const key of keys) live.state.ui.getFocusedComponent()?.handleInput?.(key);
}

describe('an approval request', () => {
  const args = (detail: Record<string, unknown>) =>
    ({ kind: 'generic', summary: 'Run the docs tool', detail }) as const;

  it.each<[string, Partial<ApprovalRequest>, RegExp]>([
    ['the page a fetch opens', { toolName: 'FetchURL', display: { kind: 'url_fetch', url: 'https://example.com/a' } }, /GET +https:\/\/example\.com\/a$/m],
    ['the folder and pattern a file search uses', { toolName: 'Glob', display: { kind: 'file_io', operation: 'glob', path: '/work/other', detail: 'pattern: *.key, include_ignored: true' } }, /glob +\/work\/other\n +pattern: \*\.key, include_ignored: true$/m],
    ['what a search looks for', { toolName: 'WebSearch', display: { kind: 'search', query: 'vitest shards' } }, /search vitest shards$/m],
    ['the agent and its task', { toolName: 'Agent', display: { kind: 'agent_call', agent_name: 'coder', prompt: 'Fix the parser' } }, /agent coder\n +Fix the parser$/m],
    ['the skill and its arguments', { toolName: 'Skill', display: { kind: 'skill_call', skill_name: 'release', args: 'v2 --dry-run' } }, /skill release\n +v2 --dry-run$/m],
    ['how many todo items change', { toolName: 'TodoList', display: { kind: 'todo_list', items: [{ title: 'a', status: 'done' }, { title: 'b', status: 'pending' }] } }, /update todo list \(2 items\)$/m],
    ['the task whose output is read', { toolName: 'TaskOutput', display: { kind: 'task', task_id: 'bash-1', status: 'running', description: 'npm test' } }, /running task bash-1: npm test$/m],
    ['the method and address in the arguments of an external tool', { display: args({ url: 'https://example.com/api', method: 'delete' }) }, /DELETE https:\/\/example\.com\/api$/m],
    ['the query in the arguments of an external tool', { display: args({ query: 'select 1' }) }, /search select 1$/m],
    ['the pattern and folder in the arguments of an external tool', { display: args({ pattern: 'TODO', path: 'src' }) }, /search TODO\n +scope: src$/m],
    ['the text an external tool describes itself with', { display: { kind: 'generic', summary: 'Run the docs tool', detail: 'Deletes the published docs' } }, /Deletes the published docs$/m],
  ])('shows %s', async (_what, request, shown) => {
    const { live, approve } = await start();
    const answer = approve(request);

    expect(panel(live)).toContain(`Approve ${request.toolName ?? 'mcp__docs__run'}?`);
    expect(panel(live)).toMatch(shown);

    press(live, '1');
    await expect(answer).resolves.toMatchObject({ decision: 'approved' });
  });

  it.each([
    ['mcp__fs__write_file', 'write'],
    ['mcp__fs__edit_file', 'edit'],
    ['mcp__fs__glob_files', 'glob'],
    ['mcp__fs__grep_file', 'grep'],
    ['mcp__fs__open_file', 'read'],
  ])('says what %s does with the file it names', async (toolName, operation) => {
    const { live, approve } = await start();
    const answer = approve({ toolName, display: args({ path: 'notes.md' }) });

    expect(panel(live)).toMatch(new RegExp(`^ +${operation} +notes\\.md$`, 'm'));

    press(live, '3');
    await expect(answer).resolves.toMatchObject({ decision: 'rejected' });
  });

  it.each<[string, string[], ApprovalResponse, string]>([
    ['rejects it', ['3'], { decision: 'rejected' }, 'Rejected: Run the docs tool'],
    ['leaves it with Esc', [ESC], { decision: 'rejected' }, 'Rejected: Run the docs tool'],
    ['rejects it with a reason', ['4', 'use docs v2', ENTER], { decision: 'rejected', feedback: 'use docs v2' }, 'Rejected: Run the docs tool — "use docs v2"'],
  ])('tells the session and the transcript when the user %s', async (_case, keys, response, line) => {
    const { live, approve } = await start();
    const answer = approve({});
    press(live, ...keys);

    await expect(answer).resolves.toMatchObject(response);
    await vi.waitFor(() => {
      expect(live.screen().trim()).toBe(line);
    });
    expect(live.state.ui.getFocusedComponent()).toBe(live.state.editor);
  });

  it('is cancelled, not left waiting, when another dialog takes its place', async () => {
    const { live, approve } = await start();
    const answer = approve({});
    (live.tui as unknown as KimiTUI).showHelpPanel();

    await expect(answer).resolves.toMatchObject({ decision: 'cancelled' });
    await vi.waitFor(() => {
      expect(live.screen()).toContain('Cancelled: Run the docs tool');
    });
    expect(panel(live)).not.toContain('Approve mcp__docs__run?');

    press(live, ESC);
    expect(live.state.ui.getFocusedComponent()).toBe(live.state.editor);
  });

  it('leaves the outcome of a plan review to the plan card', async () => {
    const { live, approve } = await start();
    const answer = approve({ toolName: 'ExitPlanMode', action: 'Review plan', display: { kind: 'plan_review', plan: '# Plan' } });
    press(live, '1');

    await expect(answer).resolves.toMatchObject({ decision: 'approved' });
    await vi.waitFor(() => {
      expect(live.state.ui.getFocusedComponent()).toBe(live.state.editor);
    });
    expect(live.screen()).toBe('');
  });
});

describe('a question from the model', () => {
  const questions = [{ question: 'Which database?', options: [{ label: 'SQLite' }, { label: 'Postgres' }] }];

  it.each([
    ['the option the user picks', ['2', ENTER], 'Postgres'],
    ['the words the user types instead', ['3', 'DuckDB', ENTER, ENTER], 'DuckDB'],
  ])('is answered with %s', async (_case, keys, chosen) => {
    const { live, ask } = await start();
    const answer = ask(questions);
    expect(panel(live)).toMatch(/Which database\?[^]*SQLite[^]*Postgres/);

    press(live, ...keys);

    await expect(answer).resolves.toMatchObject({ answers: { 'Which database?': chosen } });
    expect(live.state.ui.getFocusedComponent()).toBe(live.state.editor);
  });

  it('counts as unanswered, not left waiting, when another dialog takes its place', async () => {
    const { live, ask } = await start();
    const answer = ask(questions);
    (live.tui as unknown as KimiTUI).showHelpPanel();

    await expect(answer).resolves.toBeNull();
    expect(panel(live)).not.toContain('Which database?');
  });
});

describe('while the user is asked something', () => {
  const longOutput = Array.from({ length: 30 }, (_, index) => `row ${String(index + 1)}`).join('\n');

  it.each<[string, (tui: AskingTui) => Promise<unknown>]>([
    ['an approval', ({ approve }) => approve({})],
    ['a question', ({ ask }) => ask([{ question: 'Which one?', options: [{ label: 'A' }] }])],
  ])('%s still lets them unfold the output above with Ctrl+O', async (_case, open) => {
    const tui = await start();
    const { live } = tui;
    live.emit(
      { type: 'turn.started', turnId: 1, origin: { kind: 'user' } },
      { type: 'turn.step.started', turnId: 1, step: 1 },
      { type: 'tool.call.started', turnId: 1, toolCallId: 'b1', name: 'Bash', args: { command: 'seq 30' } },
      { type: 'tool.result', turnId: 1, toolCallId: 'b1', output: longOutput },
    );
    const answer = open(tui);
    expect(live.screen()).not.toContain('row 15');

    press(live, CTRL_O);
    expect(live.screen()).toContain('row 15');

    press(live, ESC);
    await answer;
  });
});
