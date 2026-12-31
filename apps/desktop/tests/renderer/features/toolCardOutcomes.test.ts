// @vitest-environment jsdom
import { computed, h, reactive, type InjectionKey } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      props: { text: { type: String, default: '' } },
      setup: (props) => () => vue.h('p', props.text),
    }),
  };
});

import {
  ResolveAgentModelKey,
  ResolveAgentTaskIdKey,
  ResolveAgentTaskStateKey,
  ResolveDetachableTaskKey,
} from '../../../src/renderer/client/contracts';
import { panelApiKey } from '../../../src/renderer/client/panel';
import { HistoryStateKey } from '../../../src/renderer/core/contracts';
import type { TaskItem, ToolCall } from '../../../src/renderer/core/client/types';
import CronNotice from '../../../src/renderer/features/chat/CronNotice.vue';
import ToolCallCard from '../../../src/renderer/features/chat/ToolCall.vue';
import { cronToolContexts, CronToolContextKey } from '../../../src/renderer/features/chat/tool-calls/cronToolContext';
import { cleanup, msg, render, screen, settle, textOf, within } from './helpers/dom';

const openFile = vi.fn();
const openAgent = vi.fn();

function call(tool: Partial<ToolCall> & Pick<ToolCall, 'name'>): ToolCall {
  return reactive({ id: 'call-1', arg: '{}', status: 'ok', ...tool }) as ToolCall;
}

function renderCard(
  tool: ToolCall,
  { provide = [], onDetach, onOpenMedia }: {
    provide?: Array<[InjectionKey<unknown>, unknown]>;
    onDetach?: (id: string) => void;
    onOpenMedia?: (request: unknown) => void;
  } = {},
) {
  return render(
    { render: () => h(ToolCallCard, { tool, onDetach, onOpenMedia }) },
    {},
    { provide: [[panelApiKey as InjectionKey<unknown>, { openFile, openAgent }], ...provide] },
  );
}

async function expand(): Promise<void> {
  screen.getByRole('button', { name: msg('tools.disclosure.expand') }).click();
  await settle();
}

function expandable(): boolean {
  return screen.queryByRole('button', { name: msg('tools.disclosure.expand') }) !== null;
}

function fields(): string[] {
  const terms = [...document.querySelectorAll('dt')];
  return terms.map((term) => `${textOf(term)}: ${textOf(term.nextElementSibling)}`);
}

function head(): Element {
  return document.querySelector('[data-scroll-anchor-id]')!.firstElementChild!;
}

function statusName(): string | undefined {
  return within(head()).queryByRole('status')?.getAttribute('aria-label') ?? undefined;
}

function isRunningRow(): boolean {
  return document.querySelector('.tool-line')?.classList.contains('is-running') === true;
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('sub agent card', () => {
  const provideAgents = (overrides: {
    agentId?: string;
    detachable?: boolean;
    state?: TaskItem['state'];
  }): Array<[InjectionKey<unknown>, unknown]> => [
    [ResolveAgentTaskIdKey as InjectionKey<unknown>, (id: string) => (id === 'call-1' ? overrides.agentId : undefined)],
    [
      ResolveAgentModelKey as InjectionKey<unknown>,
      (id: string, agentId?: string) => (id === 'call-1' && agentId === 'agent-7' ? { display: 'Kimi K3', effort: 'high' } : undefined),
    ],
    [ResolveAgentTaskStateKey as InjectionKey<unknown>, (id: string, agentId?: string) => (id === 'call-1' && agentId === 'agent-7' ? overrides.state : undefined)],
    [ResolveDetachableTaskKey as InjectionKey<unknown>, (id: string) => id === 'call-1' && overrides.detachable === true],
  ];

  it('names the running agent, opens its details and moves it to the background', async () => {
    const onDetach = vi.fn();
    const tool = call({
      name: 'Agent',
      status: 'running',
      arg: JSON.stringify({ description: 'Audit the dependencies', subagent_type: 'explore', prompt: 'Look around' }),
    });
    renderCard(tool, { provide: provideAgents({ agentId: 'agent-7', detachable: true }), onDetach });
    await settle();

    screen.getByText(msg('tools.agent.foregroundAgent'));
    screen.getByText('0 / 1');
    screen.getByText('Audit the dependencies');
    screen.getByText('explore · Kimi K3 · high');
    expect(isRunningRow()).toBe(true);

    screen.getByRole('button', { name: msg('tasks.toBackground') }).click();
    expect(onDetach).toHaveBeenCalledExactlyOnceWith('call-1');
    expect(openAgent).not.toHaveBeenCalled();

    screen.getByRole('button', { name: msg('tasks.openDetail') }).click();
    expect(openAgent).toHaveBeenCalledExactlyOnceWith('agent-7');

    tool.status = 'ok';
    await settle();
    screen.getByText('1 / 1');
    expect(statusName()).toBeUndefined();
    expect(isRunningRow()).toBe(false);
    expect(screen.queryByRole('button', { name: msg('tasks.toBackground') })).toBeNull();
  });

  it.each<[TaskItem['state'] | undefined, string | undefined, string]>([
    ['run', msg('tools.agent.status.running'), '0 / 1'],
    ['done', undefined, '1 / 1'],
    ['fail', msg('tools.agent.status.error'), '0 / 1'],
    ['cancelled', msg('tools.agent.status.cancelled'), '0 / 1'],
    [undefined, undefined, '1 / 1'],
  ])('shows a launched background agent whose task is %s by the state of the task', async (state, status, progress) => {
    renderCard(
      call({ name: 'Agent', agentId: 'agent-7', arg: JSON.stringify({ description: 'Watch the build', run_in_background: true }) }),
      { provide: provideAgents({ state, detachable: true }) },
    );
    await settle();

    screen.getByText(msg('tools.agent.backgroundAgent'));
    screen.getByText(progress);
    expect(statusName()).toBe(status);
    expect(isRunningRow()).toBe(state === 'run');
  });

  it('does not read a background task state into a foreground agent or offer to detach one that cannot be moved', async () => {
    renderCard(
      call({ name: 'Agent', status: 'running', agentId: 'agent-7', arg: JSON.stringify({ description: 'Fix lint' }) }),
      { provide: provideAgents({ state: 'done', detachable: false }) },
    );
    await settle();

    expect(isRunningRow()).toBe(true);
    expect(statusName()).toBe(msg('tools.agent.status.running'));
    screen.getByText('0 / 1');
    screen.getByText('Kimi K3 · high');
    expect(screen.queryByRole('button', { name: msg('tasks.toBackground') })).toBeNull();
  });

  it.each([
    ['only the agent type is known', JSON.stringify({ subagent_type: 'explore' }), 'explore'],
    ['the arguments are not readable', 'not json', msg('tools.label.task')],
    ['there are no arguments yet', '', msg('tools.label.task')],
  ])('falls back to another title when %s and stays closed to clicks without an agent', async (_case, arg, title) => {
    renderCard(call({ name: 'Agent', status: 'running', arg }));
    await settle();

    const heading = screen.getByText(title);
    heading.click();
    expect(openAgent).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: msg('tasks.openDetail') })).toBeNull();
  });
});

it.each<[string, Partial<ToolCall> & Pick<ToolCall, 'name'>, boolean]>([
  ['an agent', { name: 'Agent', arg: '{"description":"Audit"}' }, true],
  ['a plan that starts open', { name: 'ExitPlanMode', planPath: '/work/plan.md', defaultExpanded: true }, true],
  ['a plan', { name: 'ExitPlanMode', planPath: '/work/plan.md' }, false],
])('keeps the card of %s as the reader left it after scrolling away and back', async (_name, tool, open) => {
  const history = new Map<string, unknown>();
  const label = (isOpen: boolean) => msg(isOpen ? 'tools.disclosure.collapse' : 'tools.disclosure.expand');
  const show = async () => {
    renderCard(call(tool), { provide: [[HistoryStateKey as InjectionKey<unknown>, history]] });
    await settle();
  };
  await show();
  screen.getByRole('button', { name: label(open) }).click();
  await settle();
  cleanup();
  await show();
  expect(screen.queryByRole('button', { name: label(!open) })).not.toBeNull();
  expect(screen.queryByRole('button', { name: label(open) })).toBeNull();
});

describe('to-do list card', () => {
  const todos = [
    { title: 'Write the parser', status: 'done' },
    { title: 'Cover the edge cases', status: 'in_progress' },
    { title: 'Update the docs', status: 'pending' },
  ];

  function steps(lastTitle: string): string[] {
    const list = screen.getByText(lastTitle).parentElement!.parentElement!;
    return [...list.children].map((row) => {
      const mark = row.querySelector('[data-icon]')?.getAttribute('data-icon') ?? (row.querySelector('.ui-spinner') === null ? 'none' : 'spinner');
      return `${mark} ${textOf(row)}`;
    });
  }

  it('summarizes the current step while closed and lists every step when opened', async () => {
    renderCard(call({ name: 'TodoList', arg: JSON.stringify({ todos }) }));
    await settle();
    expect(textOf(head())).toContain(`${msg('tools.label.todo')} Cover the edge cases 1 / 3`);

    await expand();
    expect(textOf(head())).toBe(`${msg('tools.disclosure.collapse')} ${msg('tools.label.todo')} 1 / 3`);
    screen.getByText('1 / 3');
    expect(steps('Update the docs')).toEqual([
      'circle-check-filled Write the parser',
      'spinner Cover the edge cases',
      'circle-empty Update the docs',
    ]);
  });

  it.each([
    ['content and completed', { todos: [{ content: 'Ship it', status: 'completed' }, { content: 'Rest' }] }, 'Ship it', 'Rest'],
    ['items with text', { items: [{ text: 'Ship it', status: 'done' }, { text: 'Rest', status: 'later' }, { status: 'done' }, 'Loose words', null] }, 'Ship it', 'Rest'],
    ['the active form', { todos: [{ activeForm: 'Shipping it', status: 'completed' }, { activeForm: 'Resting', status: 'pending' }] }, 'Shipping it', 'Resting'],
  ])('reads lists written with %s', async (_shape, arg, finished, open) => {
    renderCard(call({ name: 'TodoWrite', arg: JSON.stringify(arg) }));
    await settle();
    expect(textOf(head())).toContain('1 / 2');
    await expand();
    expect(steps(open)).toEqual([`circle-check-filled ${finished}`, `circle-empty ${open}`]);
  });

  it('shows the returned list when the agent only reads it and offers nothing to open when there is nothing', async () => {
    renderCard(call({ name: 'TodoList', output: ['Current todo list:', '[done] Write the parser'] }));
    await settle();
    await expand();
    screen.getByText('[done] Write the parser');
    cleanup();

    renderCard(call({ name: 'TodoList' }));
    await settle();
    expect(expandable()).toBe(false);
    expect(textOf(document.body)).toBe(msg('tools.label.todo'));
  });

  it('opens by itself once a list that should start open has arrived', async () => {
    const tool = call({ name: 'TodoList', arg: '', status: 'running', defaultExpanded: true });
    renderCard(tool);
    await settle();
    expect(expandable()).toBe(false);
    expect(isRunningRow()).toBe(true);
    expect(statusName()).toBe(msg('tools.agent.status.running'));

    tool.arg = JSON.stringify({ todos });
    tool.status = 'ok';
    await settle();
    expect(statusName()).toBeUndefined();
    expect(isRunningRow()).toBe(false);
    screen.getByRole('button', { name: msg('tools.disclosure.collapse') });
    screen.getByText('Update the docs');
  });
});

describe('scheduled prompt cards', () => {
  const created = (extra: string) => [`id: job-1\ncron: 7 9 * * 1-5\nhumanSchedule: x\n${extra}`];

  it('lists what was scheduled, how often it repeats and when it runs next', async () => {
    renderCard(call({
      name: 'CronCreate',
      arg: JSON.stringify({ cron: '7 9 * * 1-5', prompt: 'Check the deploy' }),
      output: created('recurring: true\nnextFireAt: 2026-09-21T09:07:18.306+08:00'),
    }));
    await settle();
    screen.getByText(msg('tools.label.cron_create'));
    expect(textOf(head())).toContain(msg('tools.cron.schedule.weekdaysAt', { time: '09:07' }));
    await expand();
    expect(fields()).toEqual([
      'ID: job-1',
      'Cron expression: 7 9 * * 1-5',
      'Schedule: Weekdays at 09:07',
      'Prompt: Check the deploy',
      'Repeats: Recurring',
      'Next run: Sep 21, 2026, 09:07',
    ]);
  });

  it('describes a one-time reminder by its date and shows a dash when no run is planned', async () => {
    renderCard(call({
      name: 'CronCreate',
      arg: JSON.stringify({ cron: '49 18 19 9 *', prompt: 'Call back', recurring: false }),
      output: ['id: job-2\ncron: 49 18 19 9 *\nrecurring: false\nnextFireAt: null'],
    }));
    await settle();
    screen.getByText(msg('tools.label.cron_create_once'));
    await expand();
    expect(fields()).toEqual([
      'ID: job-2',
      'Cron expression: 49 18 19 9 *',
      'Schedule: Sep 19 at 18:49',
      'Prompt: Call back',
      'Repeats: One-shot',
      'Next run: —',
    ]);
  });

  it('recalls the prompt of a deleted job from the conversation, and shows only its id otherwise', async () => {
    const create = call({
      id: 'create',
      name: 'CronCreate',
      arg: JSON.stringify({ cron: '*/5 * * * *', prompt: 'Check the queue' }),
      output: ['id: job-1\ncron: */5 * * * *\nrecurring: true\nnextFireAt: 2026-09-21T09:05:00.000+08:00'],
    });
    const remove = call({ id: 'remove', name: 'CronDelete', arg: '{"id":"job-1"}', output: ['Deleted cron job job-1.'] });
    const contexts = cronToolContexts([{ id: 'turn', role: 'assistant', no: 1, text: '', tools: [create, remove] }]);
    renderCard(remove, { provide: [[CronToolContextKey as InjectionKey<unknown>, computed(() => contexts)]] });
    await settle();
    await expand();
    expect(fields()).toEqual([
      'ID: job-1',
      'Cron expression: */5 * * * *',
      'Schedule: Every 5 minutes',
      'Prompt: Check the queue',
      'Repeats: Recurring',
    ]);
    cleanup();

    renderCard(remove);
    await settle();
    await expand();
    expect(fields()).toEqual(['ID: job-1']);
  });

  it('lists every job with its prompt, schedule and next run', async () => {
    renderCard(call({
      name: 'CronList',
      output: [[
        'cron_jobs: 3',
        'id: job-1\ncron: 0 * * * *\nprompt: "line one\\nline two"\nnextFireAt: 2026-09-21T09:00:00.000+08:00\nrecurring: true\nstale: true',
        '---',
        'id: job-2\ncron: 0 9 * * 1,3\nprompt: ""\nnextFireAt: null\nrecurring: true\nstale: false',
        '---',
        'id: job-3\ncron: 49 18 19 9 *\nprompt: Call back\nnextFireAt: 2026-09-19T18:49:00.000+08:00\nrecurring: false\nstale: false',
      ].join('\n')],
    }));
    await settle();
    await expand();
    const list = screen.getByText('line one line two').parentElement!.parentElement!;
    expect([...list.children].map((row) => textOf(row))).toEqual([
      'line one line two job-1 · Hourly at minute 0 · Recurring · Sep 21, 2026, 09:00 · final delivery',
      'job-2 job-2 · 0 9 * * 1,3 · Recurring · —',
      'Call back job-3 · Sep 19 at 18:49 · One-shot · Sep 19, 2026, 18:49',
    ]);
  });

  it('says when there are no jobs', async () => {
    renderCard(call({ name: 'CronList', output: ['cron_jobs: 0\nNo cron jobs scheduled.'] }));
    await settle();
    await expand();
    screen.getByText(msg('tools.cron.none'));
    expect(document.body.textContent).not.toContain('No cron jobs scheduled.');
  });

  it('keeps the request and the reason readable when scheduling fails', async () => {
    const arg = JSON.stringify({ cron: '61 * * * *', prompt: 'Check the deploy' });
    renderCard(call({ name: 'CronCreate', status: 'error', arg, output: ['Invalid cron expression: minute 61', 'Use 0-59.'] }));
    await settle();
    expect(statusName()).toBe(msg('tools.agent.status.error'));
    await expand();
    expect(fields()).toEqual([]);
    screen.getByText(arg);
    screen.getByText('Invalid cron expression: minute 61');
    screen.getByText('Use 0-59.');
  });

  it('opens by itself when a job that should start open finishes', async () => {
    const tool = call({ name: 'CronDelete', arg: '', status: 'running', defaultExpanded: true });
    renderCard(tool);
    await settle();
    expect(expandable()).toBe(false);

    tool.output = ['Deleted cron job job-1.'];
    tool.status = 'ok';
    await settle();
    screen.getByRole('button', { name: msg('tools.disclosure.collapse') });
    expect(fields()).toEqual(['ID: job-1']);
  });
});

describe('scheduled reminder notice', () => {
  const headOf = () => textOf(screen.getByRole('status').firstElementChild);

  it.each([
    ['a repeating job', { jobId: 'job-1', cron: '*/5 * * * *', recurring: true }, 'Scheduled reminder fired · Every 5 minutes'],
    ['a schedule without a plain description', { jobId: 'job-1', cron: '0 9 * * 1,3', recurring: true }, 'Scheduled reminder fired · 0 9 * * 1,3'],
    ['a one-time job', { jobId: 'job-1', cron: '49 18 19 9 *', recurring: false }, 'Scheduled reminder fired · one-shot'],
    ['several merged runs', { cron: '0 * * * *', recurring: true, coalescedCount: 3 }, 'Scheduled reminder fired · Hourly at minute 0 · 3 fires coalesced'],
    ['a single run', { cron: '0 * * * *', recurring: true, coalescedCount: 1 }, 'Scheduled reminder fired · Hourly at minute 0'],
    ['the last run of an expired job', { cron: '0 * * * *', recurring: true, stale: true }, 'Scheduled reminder fired · Hourly at minute 0 · final delivery'],
    ['runs missed while the app was closed', { missedCount: 2 }, 'Missed scheduled reminders · 2 missed'],
    ['a notice without job details', undefined, 'Scheduled reminder fired'],
  ])('describes %s', async (_case, cron, head) => {
    render(CronNotice, { text: 'Check the deploy', cron });
    await settle();
    expect(headOf()).toBe(head);
    screen.getByText('Check the deploy');
  });

  it('names its job while the pointer is on the title', async () => {
    vi.useFakeTimers();
    render(CronNotice, { text: 'Check the deploy', cron: { jobId: 'job-1', cron: '0 * * * *', recurring: true } });
    await settle();
    document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    screen.getByText('Scheduled reminder fired · Hourly at minute 0').dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 24, clientY: 18 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(textOf(screen.getByRole('tooltip'))).toBe('job job-1');
  });

  it('leaves out the bubble when the reminder has no prompt', async () => {
    render(CronNotice, { text: '', cron: { missedCount: 1 } });
    await settle();
    expect(textOf(screen.getByRole('status'))).toBe('Missed scheduled reminders · 1 missed');
  });
});

describe('question card', () => {
  const questions = [
    { question: 'Which database?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] },
    { question: 'Which extras?', multi_select: true, options: [{ label: 'Tests' }, { label: 'Docs' }, { label: 'CI' }] },
    { question: 'Anything else?', options: [{ label: 'No' }] },
  ];
  const ask = (answers: Record<string, unknown>, extra: Partial<ToolCall> = {}) =>
    call({ name: 'AskUserQuestion', arg: JSON.stringify({ questions }), output: [JSON.stringify({ answers, note: '' })], ...extra });

  it('pairs each question with the chosen options and own words', async () => {
    renderCard(ask({ 'Which database?': 'SQLite', q_1: 'opt_1_0,CI,benchmarks', 'Anything else?': true }));
    await settle();
    screen.getByText(msg('tools.ask.collected'));
    const first = screen.getByText('Which database?').parentElement!.parentElement!;
    expect([...first.children].map((row) => textOf(row))).toEqual([
      'Which database? SQLite',
      'Which extras? Tests, CI, and benchmarks',
      `Anything else? ${msg('tools.ask.answered')}`,
    ]);

    screen.getByRole('button', { name: msg('tools.disclosure.collapse') }).click();
    await settle();
    expect(expandable()).toBe(true);
  });

  it('marks a skipped question as unanswered', async () => {
    renderCard(ask({ 'Which database?': 'Postgres' }));
    await settle();
    expect(textOf(screen.getByText('Which extras?').parentElement)).toBe(`Which extras? ${msg('tools.ask.unanswered')}`);
  });

  it.each([
    ['dismissed', JSON.stringify({ answers: {}, note: 'User dismissed the question.' })],
    ['empty', JSON.stringify({ answers: {} })],
  ])('keeps the question with no answer after a %s reply', async (_case, line) => {
    renderCard(ask({}, { output: [line] }));
    await settle();
    expect(textOf(document.body)).toBe(`Which database? —— ${msg('tools.ask.unanswered')}`);
  });

  it('announces a question left in the background and lists it on demand', async () => {
    renderCard(call({
      name: 'AskUserQuestion',
      arg: JSON.stringify({ questions, background: true }),
      output: ['task_id: question-1'],
    }));
    await settle();
    screen.getByText(msg('tools.ask.background'));
    expect(textOf(document.body)).toContain(`Which database? ${msg('tools.ask.more', { count: 2 })}`);
    screen.getByText(msg('tools.ask.waiting'));
    await expand();
    screen.getByText('Anything else?');
    expect(document.body.textContent).not.toContain('task_id: question-1');
  });

  it('shows the reason when asking failed', async () => {
    renderCard(call({ name: 'AskUserQuestion', status: 'error', arg: JSON.stringify({ questions }), output: ['Questions are disabled here.'] }));
    await settle();
    expect(statusName()).toBe(msg('tools.agent.status.error'));
    screen.getByRole('button', { name: msg('tools.disclosure.collapse') });
    expect([...document.querySelectorAll('div')].filter((el) => el.childElementCount === 0 && el.textContent === 'Questions are disabled here.')).toHaveLength(1);
  });
});

describe('plan card', () => {
  const path = '/work/.kimi/plans/refactor.md';

  it.each([
    ['approved', { state: 'approved', selectedOption: 'Start with the API' }, [`${msg('tools.plan.selectedOption')} Start with the API`]],
    ['rejected', { state: 'rejected', feedback: 'Too broad' }, [`${msg('tools.plan.feedback')} Too broad`]],
    ['cancelled', { state: 'cancelled' }, []],
    ['pending', { state: 'pending' }, []],
  ] as const)('shows a plan that is %s with the decision and opens its file', async (state, review, notes) => {
    const write = vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true);
    vi.stubGlobal('kimiDesktop', { writeClipboardText: write });
    renderCard(call({
      name: 'ExitPlanMode',
      timing: '1m 2s',
      plan: { toolCallId: 'call-1', plan: '# Refactor the API', path, review: { ...review } },
    }));
    await settle();
    screen.getByText(msg('tools.label.plan'));
    screen.getByText(msg(`tools.plan.review.${state}`));
    screen.getByText('1m 2s');
    await expand();
    screen.getByText('# Refactor the API');
    const shown = [msg('tools.plan.selectedOption'), msg('tools.plan.feedback')]
      .map((label) => screen.queryByText(label)?.parentElement)
      .filter((row) => row !== undefined && row !== null)
      .map((row) => textOf(row));
    expect(shown).toEqual(notes);

    screen.getByRole('button', { name: path }).click();
    expect(openFile).toHaveBeenCalledExactlyOnceWith({ path, content: '# Refactor the API' });
    screen.getByRole('button', { name: msg('common.copy') }).click();
    await settle();
    expect(write).toHaveBeenCalledExactlyOnceWith('# Refactor the API');
  });

  it('offers the file of a plan whose text is not in the conversation, and the reason when there is no plan', async () => {
    renderCard(call({ name: 'ExitPlanMode', planPath: path }));
    await settle();
    await expand();
    screen.getByText(msg('tools.output.empty'));
    expect(screen.queryByRole('button', { name: msg('common.copy') })).toBeNull();
    screen.getByRole('button', { name: path }).click();
    expect(openFile).toHaveBeenCalledExactlyOnceWith({ path, content: undefined });
    cleanup();

    renderCard(call({ name: 'ExitPlanMode', status: 'error', output: ['Not in plan mode.'] }));
    await settle();
    await expand();
    screen.getByText('Not in plan mode.');
    cleanup();

    renderCard(call({ name: 'ExitPlanMode', status: 'running' }));
    await settle();
    expect(expandable()).toBe(false);
  });
});

describe('file cards', () => {
  it('lists a folder as plain text', async () => {
    renderCard(call({ name: 'LS', arg: '{"path":"/work/src"}', output: ['lib/', 'main.ts'] }));
    await settle();
    expect(textOf(head())).toContain(`${msg('tools.label.ls')} /work/src`);
    await expand();
    screen.getByText('main.ts').click();
    expect(openFile).not.toHaveBeenCalled();
  });

  it('counts search results and leaves lines without a place alone', async () => {
    renderCard(call({ name: 'Grep', arg: '{"pattern":"TODO","glob":"*.ts"}', output: ['src/a.ts:12:  // TODO later', '', 'Results truncated'] }));
    await settle();
    expect(textOf(head())).toContain(`${msg('tools.label.grep')} TODO *.ts ${msg('tools.chip.results', { count: 2 })}`);
    await expand();
    screen.getByRole('button', { name: 'Results truncated' }).click();
    expect(openFile).not.toHaveBeenCalled();
    screen.getByRole('button', { name: 'src/a.ts:12 // TODO later' }).click();
    expect(openFile).toHaveBeenCalledExactlyOnceWith({ path: 'src/a.ts', line: 12 });
  });

  it('shows the answers of a web search as plain text', async () => {
    renderCard(call({ name: 'WebSearch', arg: '{"query":"kimi code"}', output: ['a.ts:12: looks like a match'] }));
    await settle();
    expect(textOf(head())).toContain(`${msg('tools.label.search')} kimi code`);
    await expand();
    screen.getByText('a.ts:12: looks like a match').click();
    expect(openFile).not.toHaveBeenCalled();
  });

  it('copies an edit as a change and opens the file from the opened card', async () => {
    const write = vi.fn<(text: string) => Promise<boolean>>().mockResolvedValue(true);
    vi.stubGlobal('kimiDesktop', { writeClipboardText: write });
    renderCard(call({
      name: 'Edit',
      arg: JSON.stringify({ path: '/work/src/main.ts', old_string: 'const a = 1;', new_string: 'const a = 2;\nconst b = 3;' }),
      output: ['Replaced 1 occurrence in /work/src/main.ts'],
    }));
    await settle();
    expect(textOf(head())).toContain('main.ts +2 −1');
    await expand();
    expect(textOf(head())).toContain('main.ts');
    expect(document.querySelector('.ed-path')).toBeNull();
    expect(screen.getByRole('button', { name: 'main.ts' }).getAttribute('data-file-path')).toBe('/work/src/main.ts');
    screen.getByRole('button', { name: 'main.ts' }).click();
    expect(openFile).toHaveBeenCalledExactlyOnceWith({ path: '/work/src/main.ts' });
    screen.getByRole('button', { name: msg('common.copy') }).click();
    await settle();
    expect(write).toHaveBeenCalledExactlyOnceWith('-const a = 1;\n+const a = 2;\n+const b = 3;');
  });

  it('shows a failed edit without line counts and with the reason', async () => {
    renderCard(call({
      name: 'Edit',
      status: 'error',
      arg: JSON.stringify({ path: '/work/src/main.ts', old_string: 'x', new_string: 'y' }),
      output: ['old_string not found'],
    }));
    await settle();
    expect(textOf(head())).toContain('main.ts');
    expect(document.body.textContent).not.toContain('+1');
    await expand();
    screen.getByText('old_string not found');
  });

  it('marks a new file as created and shows what was written', async () => {
    renderCard(call({ name: 'Write', arg: JSON.stringify({ path: '/work/notes.txt', content: 'first line' }), output: ['Wrote 10 bytes'] }));
    await settle();
    expect(textOf(head())).toContain(`${msg('tools.label.write')} notes.txt`);
    screen.getByText(msg('tools.chip.created'));
    expect(document.body.textContent).not.toContain('first line');
    await expand();
    screen.getByText('first line');
    expect(document.body.textContent).not.toContain('Wrote 10 bytes');
  });
});

describe('media in a tool result', () => {
  it.each([
    [{ kind: 'video', url: '/api/v1/files/f1', fileId: 'f1', path: '/work/out/demo.mp4', mimeType: 'video/mp4', bytes: 3 * 1024 * 1024, dimensions: '1920x1080' }, 'demo.mp4', 'video/mp4 · 3.0 MB · 1920x1080'],
    [{ kind: 'video', url: '/api/v1/files/f2', fileId: 'f2', mimeType: 'video/mp4', bytes: 2048 }, 'mcp__studio__render · video/mp4 · 2.0 KB', 'video/mp4 · 2.0 KB'],
  ] as const)('names a video and opens it in the viewer', async (media, name, details) => {
    const onOpenMedia = vi.fn();
    renderCard(call({ name: 'mcp__studio__render', output: ['done'], media: { ...media } }), { onOpenMedia });
    await settle();
    await expand();
    screen.getByText(details);
    expect(document.querySelector('video')).toBeNull();
    screen.getByRole('button', { name }).click();
    expect(onOpenMedia).toHaveBeenCalledExactlyOnceWith({ media: expect.objectContaining({ kind: 'video', fileId: media.fileId }), originImg: null });
  });

  it('shows the first frame of a video that is already here', async () => {
    renderCard(call({ name: 'mcp__studio__render', output: ['done'], media: { kind: 'video', url: 'blob:clip', fileId: 'f1', path: '/work/out/demo.mp4' } }));
    await settle();
    await expand();
    expect(document.querySelector('video')?.getAttribute('src')).toBe('blob:clip');
    expect(document.querySelector('video')?.controls).toBe(false);
  });

  it('plays a sound in place', async () => {
    renderCard(call({ name: 'mcp__studio__speak', output: ['done'], media: { kind: 'audio', url: 'blob:voice', mimeType: 'audio/mpeg', bytes: 512 } }));
    await settle();
    await expand();
    screen.getByText('audio/mpeg · 512 B');
    expect(document.querySelector('audio')?.getAttribute('src')).toBe('blob:voice');
    expect(document.querySelector('audio')?.controls).toBe(true);
  });
});

describe('wait card', () => {
  const finished = (status: string) => [
    `wait_status: completed\nwaited_ms: 4200\ntimeout_ms: 60000\n\n[finished]\ntask_id: bash-1\ndescription: Build the bundle\nstatus: ${status}`,
  ];

  it('keeps normal completed waits on plain row text and lists task status in expanded fields', async () => {
    renderCard(call({ name: 'WaitFor', arg: '{"task_id":"bash-1"}', output: finished('completed') }));
    await settle();
    expect(textOf(head())).toContain('Build the bundle');
    expect(document.querySelector('.tl-lead [role="status"]')).toBeNull();
    await expand();
    const fields = [...document.querySelectorAll('.wf-fields dt')];
    const idx = fields.findIndex((el) => el.textContent === msg('tools.waitfor.field.taskStatus'));
    expect(textOf(fields[idx]!.nextElementSibling!)).toBe(msg('conversation.notification.status.completed'));
  });

  it.each([
    ['failed', '.tl-status-err'],
    ['lost', '.tl-status-err'],
    ['killed', '.tl-status-dim'],
    ['timed_out', '.tl-status-dim'],
  ])('says how the awaited task ended with inline status text when it is %s', async (status, selector) => {
    renderCard(call({ name: 'WaitFor', arg: '{"task_id":"bash-1"}', output: finished(status) }));
    await settle();
    expect(textOf(head())).toContain('Build the bundle');
    const label = msg(`conversation.notification.status.${status}`);
    expect(textOf(document.querySelector(`.tl-lead ${selector}`)!)).toBe(`· ${label}`);
  });
});
