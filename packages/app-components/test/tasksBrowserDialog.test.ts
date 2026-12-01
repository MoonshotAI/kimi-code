// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { tasksStore } from '@moonshot-ai/app-client/stores';
import type { SessionTask } from '@moonshot-ai/app-core/api';
import type { ConversationTurn } from '@moonshot-ai/app-core/conversation';
import TasksBrowserDialog from '../src/dialogs/TasksBrowserDialog.vue';

const harness = vi.hoisted(() => ({
  watch: vi.fn<(sessionId: string, agentId: string, taskId: string) => void>(),
  unwatch: vi.fn<(sessionId: string, agentId: string, taskId: string) => void>(),
  activate: vi.fn<(sessionId: string, agentId: string) => void>(),
  deactivate: vi.fn<(sessionId: string, agentId: string) => void>(),
  outputs: null as null | { value: Map<string, unknown> },
  entries: null as null | { value: Map<string, unknown> },
}));

vi.mock('@moonshot-ai/app-client/client', async () => {
  const vue = await import('vue');
  const outputs = vue.shallowRef(new Map<string, unknown>());
  const entries = vue.shallowRef(new Map<string, unknown>());
  harness.outputs = outputs;
  harness.entries = entries;
  const keyOf = (sessionId: string, agentId: string, taskId: string) => `${sessionId}\0${agentId}\0${taskId}`;
  return {
    useKimiWebClient: () => ({
      // Mirrors useTaskOutputStream: a watch marks the task loading until the
      // first chunk arrives, and an unwatch drops the buffer.
      watchTaskOutput: (sessionId: string, agentId: string, taskId: string) => {
        harness.watch(sessionId, agentId, taskId);
        outputs.value = new Map([...outputs.value, [keyOf(sessionId, agentId, taskId), { status: 'loading' }]]);
      },
      unwatchTaskOutput: (sessionId: string, agentId: string, taskId: string) => {
        harness.unwatch(sessionId, agentId, taskId);
        const next = new Map(outputs.value);
        next.delete(keyOf(sessionId, agentId, taskId));
        outputs.value = next;
      },
      taskOutputOf: (sessionId: string, agentId: string, taskId: string) =>
        outputs.value.get(keyOf(sessionId, agentId, taskId)),
      auxiliaryConversations: {
        getEntry: (sessionId: string, agentId: string) => entries.value.get(`${sessionId}\0${agentId}`),
        activate: harness.activate,
        deactivate: harness.deactivate,
      },
    }),
  };
});

const SESSION_ID = 'session-1';
const MAIN = 'main';

let app: App | undefined;
let host: HTMLDivElement | undefined;

function task(overrides: Partial<SessionTask> & { taskId: string }): SessionTask {
  return { kind: 'shell', state: 'completed', detached: true, ...overrides };
}

function outputKey(taskId: string): string {
  return `${SESSION_ID}\0${MAIN}\0${taskId}`;
}

function entryKey(agentId: string): string {
  return `${SESSION_ID}\0${agentId}`;
}

function setOutput(taskId: string, state: unknown): void {
  const next = new Map(harness.outputs!.value);
  if (state === undefined) next.delete(outputKey(taskId));
  else next.set(outputKey(taskId), state);
  harness.outputs!.value = next;
}

function setEntry(agentId: string, turns: readonly ConversationTurn[]): void {
  harness.entries!.value = new Map([
    ...harness.entries!.value,
    [entryKey(agentId), { version: ref(0), view: { turns, hasMore: false } }],
  ]);
}

async function mount(tasks: readonly SessionTask[], open = true): Promise<void> {
  for (const entry of tasks) tasksStore().upsertTask(SESSION_ID, MAIN, entry);
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(TasksBrowserDialog, { open, sessionId: SESSION_ID, onClose: () => {} }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  await nextTick();
  await nextTick();
}

function row(taskId: string): HTMLElement {
  return document.querySelector<HTMLElement>(`.tasks-dialog__row[data-task-id="${taskId}"]`)!;
}

function outputText(): string | undefined {
  return document.querySelector('[data-testid="task-output"]')?.textContent ?? undefined;
}

function statusTexts(): string[] {
  return Array.from(document.querySelectorAll('.tasks-dialog__status')).map((node) => node.textContent?.trim() ?? '');
}

function activityRows(): string[] {
  return Array.from(document.querySelectorAll('.tasks-dialog__activity-row')).map((node) => node.textContent?.trim() ?? '');
}

beforeEach(() => {
  harness.watch.mockReset();
  harness.unwatch.mockReset();
  harness.activate.mockReset();
  harness.deactivate.mockReset();
  harness.outputs!.value = new Map();
  harness.entries!.value = new Map();
  tasksStore().resetTasks();
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
});

describe('TasksBrowserDialog task output', () => {
  it('watches the running task first and renders the streamed output', async () => {
    await mount([
      task({ taskId: 'done-1', description: 'finished job' }),
      task({ taskId: 'run-1', description: 'running job', state: 'running', detached: false, parentToolCallId: 'call-1' }),
    ]);
    expect(harness.watch).toHaveBeenCalledWith(SESSION_ID, MAIN, 'run-1');
    expect(statusTexts()).toContain('Loading output…');

    setOutput('run-1', { status: 'ready', text: 'line one\nline two' });
    await nextTick();
    expect(outputText()).toBe('line one\nline two');
  });

  it('switches the watch to the selected task and releases the previous one', async () => {
    await mount([task({ taskId: 'a', description: 'first' }), task({ taskId: 'b', description: 'second' })]);
    expect(harness.watch).toHaveBeenLastCalledWith(SESSION_ID, MAIN, 'a');

    row('b').click();
    await nextTick();
    expect(harness.unwatch).toHaveBeenCalledWith(SESSION_ID, MAIN, 'a');
    expect(harness.watch).toHaveBeenLastCalledWith(SESSION_ID, MAIN, 'b');

    setOutput('b', { status: 'ready', text: 'second output' });
    await nextTick();
    expect(outputText()).toBe('second output');
  });

  it('reports a failed read and an empty output instead of showing stale text', async () => {
    await mount([task({ taskId: 'a' })]);
    setOutput('a', { status: 'failed' });
    await nextTick();
    expect(statusTexts()).toContain('Could not read this task output.');

    setOutput('a', { status: 'ready', text: '' });
    await nextTick();
    expect(statusTexts()).toContain('This task printed nothing.');
    expect(outputText()).toBeUndefined();
  });

  it('releases the watch when the dialog closes', async () => {
    await mount([task({ taskId: 'a' })]);
    expect(harness.watch).toHaveBeenCalledWith(SESSION_ID, MAIN, 'a');
    app!.unmount();
    app = undefined;
    expect(harness.unwatch).toHaveBeenCalledWith(SESSION_ID, MAIN, 'a');
  });
});

describe('TasksBrowserDialog subagent activity', () => {
  it('activates the subagent conversation and lists what it did', async () => {
    const turns: ConversationTurn[] = [
      {
        turn_id: 'turn-1',
        ordinal: 1,
        kind: 'agent',
        status: 'ended',
        started_at: '2026-12-02T00:00:00.000Z',
        steps: [],
        items: [
          { item_id: 'i1', type: 'assistant_message', status: 'ended', text: 'Reading the failing test' },
          { item_id: 'i2', type: 'reasoning', status: 'ended', text: 'thinking about the parser', started_at: '2026-12-02T00:00:01.000Z' },
          {
            item_id: 'i3',
            type: 'tool_call',
            status: 'ended',
            name: 'Read',
            started_at: '2026-12-02T00:00:02.000Z',
            ended_at: '2026-12-02T00:00:03.000Z',
          },
          {
            item_id: 'i4',
            type: 'tool_call',
            status: 'ended',
            name: 'Bash',
            error: 'exit 1',
            started_at: '2026-12-02T00:00:04.000Z',
            ended_at: '2026-12-02T00:00:05.000Z',
          },
          { item_id: 'i5', type: 'user_message', status: 'ended', placement: 'opener', prompt_ids: [], origin: { kind: 'user' }, text: 'go', attachments: [], skills: [] },
        ],
      },
    ];
    setEntry('agent-7', turns);
    await mount([task({ taskId: 'agent-task', kind: 'subagent', agentId: 'agent-7', description: 'reviewer' })]);

    expect(harness.activate).toHaveBeenCalledWith(SESSION_ID, 'agent-7');
    expect(activityRows()).toEqual([
      'Reading the failing test',
      'thinking about the parser',
      '✓ Read',
      '✗ Bash',
    ]);
  });

  it('shows no activity section for a shell task and says so for an idle subagent', async () => {
    await mount([task({ taskId: 'shell-1', kind: 'shell' })]);
    expect(harness.activate).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="task-activity"]')).toBeNull();

    app!.unmount();
    app = undefined;
    document.body.innerHTML = '';
    tasksStore().resetTasks();
    await mount([task({ taskId: 'agent-task', kind: 'subagent', agentId: 'agent-9' })]);
    expect(harness.activate).toHaveBeenCalledWith(SESSION_ID, 'agent-9');
    expect(statusTexts()).toContain('No activity recorded for this subagent.');
  });

  it('deactivates the subagent conversation when the selection moves away', async () => {
    setEntry('agent-7', []);
    await mount([
      task({ taskId: 'agent-task', kind: 'subagent', agentId: 'agent-7' }),
      task({ taskId: 'shell-1', kind: 'shell' }),
    ]);
    row('shell-1').click();
    await nextTick();
    expect(harness.deactivate).toHaveBeenCalledWith(SESSION_ID, 'agent-7');
  });
});
