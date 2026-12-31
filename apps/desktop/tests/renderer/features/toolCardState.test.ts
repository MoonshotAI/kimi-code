// @vitest-environment jsdom
import type { ReadInput } from '@moonshot-ai/agent-core-v2';
import { createApp, h, nextTick, reactive, type App, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';
import { messages } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import { HistoryStateKey } from '../../../src/renderer/core/contracts';
import { resetKimiClientDeps, setKimiClientDeps } from '../../../src/renderer/client/client';
import { panelApiKey } from '../../../src/renderer/client/panel';
import { RecoveredToolKey } from '../../../src/renderer/features/chat/tool-calls/toolStatusContext';
import { ModelDisplayKey, SubagentEffortKey } from '../../../src/renderer/client/contracts';
import type { TaskItem, ToolCall } from '../../../src/renderer/core/client/types';
import BackgroundTaskTool from '../../../src/renderer/features/chat/tool-calls/BackgroundTaskTool.vue';
import EditTool from '../../../src/renderer/features/chat/tool-calls/EditTool.vue';
import GenericTool from '../../../src/renderer/features/chat/tool-calls/GenericTool.vue';
import GlobTool from '../../../src/renderer/features/chat/tool-calls/GlobTool.vue';
import GoalTool from '../../../src/renderer/features/chat/tool-calls/GoalTool.vue';
import GrepTool from '../../../src/renderer/features/chat/tool-calls/GrepTool.vue';
import ReadTool from '../../../src/renderer/features/chat/tool-calls/ReadTool.vue';
import SkillTool from '../../../src/renderer/features/chat/tool-calls/SkillTool.vue';
import WaitForTool from '../../../src/renderer/features/chat/tool-calls/WaitForTool.vue';
import WebFetchTool from '../../../src/renderer/features/chat/tool-calls/WebFetchTool.vue';
import SubagentGrid from '../../../src/renderer/features/chat/dock/SubagentGrid.vue';
import TasksPane from '../../../src/renderer/features/chat/dock/TasksPane.vue';

vi.mock('../../../src/renderer/markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      name: 'Markdown',
      props: { text: { type: String, default: '' } },
      setup: (props) => () => vue.h('div', { class: 'md-stub' }, props.text),
    }),
  };
});

let app: App | null = null;
let host: HTMLDivElement;
let history: Map<string, unknown>;
const openFile = vi.fn();
const openAgent = vi.fn();

function tool(id: string, name: string, arg: string, status: ToolCall['status'], extra: Partial<ToolCall> = {}): ToolCall {
  return { id, name, arg, status, startedAt: '2026-01-01T00:00:00.000Z', ...extra };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
    await nextTick();
  }
}

function mountTool(component: Component, current: ToolCall, locale: 'en' | 'zh' = 'en') {
  const i18n = createI18n({
    legacy: false,
    locale,
    fallbackLocale: 'en',
    messages: JSON.parse(JSON.stringify(messages)),
    warnHtmlMessage: false,
  });
  setKimiClientDeps({
    t: (key: string, params?: Record<string, unknown>) =>
      params === undefined ? i18n.global.t(key) : i18n.global.t(key, params),
  } as never);
  app = createApp({ setup: () => () => h(component, { tool: current }) });
  app.use(i18n);
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.provide(HistoryStateKey, history);
  app.provide(panelApiKey, { openFile, openAgent });
  app.mount(host);
  return i18n;
}

function head(): HTMLElement {
  return host.querySelector<HTMLElement>('.tl-head')!;
}

function isOpen(): boolean {
  return host.querySelector('.tool-line')?.classList.contains('open') === true;
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement('div');
  document.body.append(host);
  history = new Map();
  openFile.mockReset();
  openAgent.mockReset();
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  resetKimiClientDeps();
});

describe('tool card disclosure state', () => {
  it('starts collapsed by default, toggles on click and persists to history state', async () => {
    mountTool(GlobTool, tool('g1', 'Glob', '{"pattern":"*.ts"}', 'ok', { output: ['a.ts'] }));
    await settle();
    expect(isOpen()).toBe(false);

    head().click();
    await settle();
    expect(isOpen()).toBe(true);
    expect(history.get('tool:g1:open')).toBe(true);
    expect(host.querySelectorAll('.file-row')).toHaveLength(1);

    head().click();
    await settle();
    expect(isOpen()).toBe(false);
    expect(history.get('tool:g1:open')).toBe(false);
  });

  it('restores open state from history and opens initially when defaultExpanded is set', async () => {
    history.set('tool:g2:open', true);
    mountTool(GlobTool, tool('g2', 'Glob', '{"pattern":"*.ts"}', 'ok', { output: ['a.ts'] }));
    await settle();
    expect(isOpen()).toBe(true);

    app?.unmount();
    history.clear();
    mountTool(WebFetchTool, tool('f1', 'FetchURL', '{"url":"https://example.com/a"}', 'ok', { output: ['ok'], defaultExpanded: true }));
    await settle();
    expect(isOpen()).toBe(true);
  });

  it('auto-expands a defaultExpanded running card when output arrives', async () => {
    const current = reactive(tool('f2', 'FetchURL', '{"url":"https://example.com"}', 'running', { defaultExpanded: true }));
    mountTool(WebFetchTool, current);
    await settle();
    expect(isOpen()).toBe(false);

    current.output = ['fetched body'];
    current.status = 'ok';
    await settle();
    expect(isOpen()).toBe(true);
    expect(host.textContent).toContain('fetched body');
  });

  it('renders cancelled status inline in the lead with muted text', async () => {
    const i18n = mountTool(GenericTool, tool('c1', 'mcp__other__click', '{}', 'cancelled', { output: ['stopped'] }));
    await settle();
    const indicator = host.querySelector('.tl-lead .tl-status.cancelled');
    expect(indicator?.textContent?.replace(/\s+/g, ' ').trim()).toBe(`· ${i18n.global.t('tools.agent.status.cancelled')}`);
    expect(indicator?.getAttribute('role')).toBe('status');
  });

  it('renders real failures as an inline danger close icon in the lead', async () => {
    const i18n = mountTool(GenericTool, tool('e1', 'mcp__other__click', '{}', 'error', { output: ['boom'] }));
    await settle();
    const indicator = host.querySelector('.tool-line') as HTMLElement;
    expect(indicator.classList.contains('err')).toBe(true);
    const status = host.querySelector('.tl-lead .tl-status.error[role="status"]');
    expect(status?.getAttribute('aria-label')).toBe(i18n.global.t('tools.agent.status.error'));
    expect(status?.querySelector('[data-icon="close"]')).not.toBeNull();
  });

  it('softens recovered tool errors into muted non-error rows', async () => {
    const i18n = createI18n({ legacy: false, locale: 'en', messages: JSON.parse(JSON.stringify(messages)) });
    app = createApp({
      setup: () => {
        return () => h(GenericTool, { tool: tool('r1', 'mcp__browser__click', '{}', 'error', { output: ['timeout'] }) });
      },
    });
    app.use(i18n);
    app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.provide(HistoryStateKey, history);
    app.provide(panelApiKey, { openFile, openAgent });
    app.provide(RecoveredToolKey, () => true);
    app.mount(host);
    await settle();
    const row = host.querySelector('.tool-line') as HTMLElement;
    expect(row.classList.contains('soft')).toBe(true);
    expect(row.classList.contains('err')).toBe(false);
    expect(host.querySelector('.tl-lead [role="status"]')).toBeNull();
  });
});

describe('refactored tool cards render and interact', () => {
  it('BackgroundTaskTool parses task list and task output fields in zh', async () => {
    mountTool(BackgroundTaskTool, tool('bg1', 'TaskList', '{"active_only":true}', 'ok', {
      output: ['active_background_tasks: 1\n---\ntask_id: t1\ndescription: Build project\nstatus: running\nkind: shell'],
    }), 'zh');
    await settle();
    expect(host.textContent).toContain('1 个任务');
    expect(host.textContent).toContain('Build project');
    expect(host.textContent).toContain('运行中');

    app?.unmount();
    mountTool(BackgroundTaskTool, tool('bg2', 'TaskOutput', '{"task_id":"t9"}', 'ok', {
      output: ['task_id: t9\nstatus: completed\ncommand: pnpm test\nexit_code: 0\n\n[output]\nline 1'],
    }), 'zh');
    await settle();
    expect(host.textContent).toContain('已完成');
    expect(host.textContent).toContain('pnpm test');
    expect(host.textContent).toContain('line 1');
  });

  it('EditTool shows file name and diff stats, opens the file on click', async () => {
    mountTool(EditTool, tool('ed1', 'Edit', JSON.stringify({
      path: '/repo/src/app.ts',
      old_string: 'const a = 1;\nconst b = 2;',
      new_string: 'const a = 2;\nconst c = 3;',
    }), 'ok'));
    await settle();
    expect(host.querySelector('.tl-file')?.textContent).toBe('app.ts');
    expect(host.querySelector('.tl-add')?.textContent).toBe('+2');
    expect(host.querySelector('.tl-del')?.textContent).toBe('−2');

    host.querySelector<HTMLButtonElement>('.tl-file')!.click();
    expect(openFile).toHaveBeenCalledExactlyOnceWith({ path: '/repo/src/app.ts' });
  });

  it('GenericTool translates computer-use fields when expanded', async () => {
    mountTool(GenericTool, tool('gn1', 'mcp__kimi-cu__get_window_state', '{"include_text":true}', 'ok'), 'zh');
    await settle();
    head().click();
    await settle();
    expect([...host.querySelectorAll('.gt-fields dt')].map((n) => n.textContent)).toEqual(['包含文本']);
  });

  it('GlobTool lists files and opens the clicked path', async () => {
    mountTool(GlobTool, tool('gl1', 'Glob', '{"pattern":"**/*.ts","path":"/repo/src"}', 'ok', {
      output: ['/repo/src/a.ts', '/repo/src/b.ts'],
    }));
    await settle();
    expect(host.textContent).toContain('2 files');
    host.querySelectorAll<HTMLElement>('.file-row')[1]!.click();
    expect(openFile).toHaveBeenCalledExactlyOnceWith({ path: '/repo/src/b.ts' });
  });

  it('leaves the deny rule notice out of the search cards', async () => {
    mountTool(GlobTool, tool('gl2', 'Glob', '{"pattern":"**/*.ts"}', 'ok', {
      output: ['Files covered by a Read or Glob deny rule are never included in the results.', 'src/a.ts', 'src/b.ts'],
    }));
    await settle();
    expect(host.textContent).toContain('2 files');
    expect([...host.querySelectorAll('.file-row')].map((row) => row.textContent?.trim())).toEqual(['src/a.ts', 'src/b.ts']);
    mountTool(GrepTool, tool('gr2', 'Grep', '{"pattern":"TODO"}', 'ok', {
      output: ['src/a.ts', 'src/b.ts', 'Files covered by a Read deny rule are never included in the results.'],
    }));
    await settle();
    expect(host.textContent).toContain('2 results');
    expect(host.querySelectorAll('.match-row')).toHaveLength(2);
  });

  it('GrepTool lists matches and opens the clicked path with line number', async () => {
    mountTool(GrepTool, tool('gr1', 'Grep', '{"pattern":"TODO"}', 'ok', {
      output: ['/repo/src/a.ts:12:// TODO fix', 'plain line'],
    }));
    await settle();
    expect(host.textContent).toContain('2 results');
    host.querySelectorAll<HTMLElement>('.match-row')[0]!.click();
    expect(openFile).toHaveBeenCalledExactlyOnceWith({ path: '/repo/src/a.ts', line: 12 });
  });

  it.each(['running', 'error', 'cancelled'] as const)(
    'does not show an active goal when creation status is %s',
    async (status) => {
      const request = tool('go', 'CreateGoal', '{"objective":"Compare fares"}', status);
      mountTool(GoalTool, request);
      await settle();
      expect(head().textContent).toContain('Compare fares');
      expect(head().textContent).not.toContain('Active');
    },
  );

  it('GoalTool renders create, update with blank-line truncation, and budget headlines', async () => {
    mountTool(GoalTool, tool('go1', 'CreateGoal', '{"objective":"Ship v1","completionCriterion":"All tests pass"}', 'ok'), 'zh');
    await settle();
    expect(host.textContent).toContain('Ship v1');
    expect(host.textContent).toContain('进行中');
    expect(host.textContent).toContain('All tests pass');

    app?.unmount();
    mountTool(GoalTool, tool('go2', 'UpdateGoal', '{"status":"blocked"}', 'ok', {
      output: ['Status updated to blocked.', '', 'Write a concise final message.'],
    }));
    await settle();
    expect(host.textContent).toContain('Blocked');
    expect(host.textContent).toContain('Status updated to blocked.');
    expect(host.textContent).not.toContain('Write a concise final message.');

    app?.unmount();
    mountTool(GoalTool, tool('go3', 'SetGoalBudget', '{"value":5,"unit":"turns"}', 'ok'), 'zh');
    await settle();
    expect(host.textContent).toContain('5 轮');
  });

  it.each([
    ['a part of the file', { line_offset: 10, n_lines: 2 }, ':10-11', 10],
    ['more lines than the file has', { line_offset: 10, n_lines: 200 }, ':10-11', 10],
    ['the last lines', { line_offset: -2 }, ':10-11', 10],
    ['the whole file', {}, '', undefined],
  ])('ReadTool shows which lines it read and opens the file there: %s', async (_case, lines, range, line) => {
    const args = { path: '/repo/src/app.ts', ...lines } satisfies ReadInput;
    mountTool(ReadTool, tool('rd1', 'Read', JSON.stringify(args), 'ok', { output: ['10\tconst a = 1;', '11\tconst b = 2;'] }));
    await settle();
    expect(host.querySelector('.tl-main')?.textContent).toBe(`Readapp.ts${range}2 lines`);
    host.querySelector<HTMLButtonElement>('.tl-file')!.click();
    expect(openFile).toHaveBeenCalledExactlyOnceWith({ path: '/repo/src/app.ts', line });
  });

  it.each([
    [{ line_offset: 120, n_lines: 20 }, ':120-139'],
    [{ line_offset: 120 }, ':120'],
    [{ n_lines: 20 }, ':1-20'],
    [{ line_offset: -20 }, ''],
  ])('ReadTool shows the lines it asked for while the read runs: %j', async (lines, range) => {
    const args = { path: '/repo/src/app.ts', ...lines } satisfies ReadInput;
    mountTool(ReadTool, tool('rd1', 'Read', JSON.stringify(args), 'running'));
    await settle();
    expect(host.querySelector('.tl-lead')?.textContent).toBe(`Readapp.ts${range}`);
  });

  it('SkillTool shows skill name, args and error output', async () => {
    mountTool(SkillTool, tool('sk1', 'Skill', '{"skill":"write-pr","args":"#1234"}', 'ok'));
    await settle();
    expect(host.textContent).toContain('write-pr');
    expect(host.textContent).toContain('#1234');

    app?.unmount();
    mountTool(SkillTool, tool('sk2', 'Skill', '{"name":"missing"}', 'error', { output: ['Skill not found'] }));
    await settle();
    expect(host.textContent).toContain('Skill not found');
  });

  it('WaitForTool renders waiting, completed details and timed-out running samples', async () => {
    mountTool(WaitForTool, tool('wf1', 'WaitFor', '{"task_id":"task-42"}', 'running'));
    await settle();
    expect(host.textContent).toContain('task-42');

    app?.unmount();
    mountTool(WaitForTool, tool('wf2', 'WaitFor', '{"task_id":"task-42"}', 'ok', {
      output: ['wait_status: completed\ntask_id: task-42\nwaited_ms: 1500\ntimeout_ms: 60000\n\n[finished]\nstatus: completed\ndescription: Build done\n\n[output]\nBuild log line'],
    }));
    await settle();
    expect(host.textContent).toContain('Build done');
    expect(host.textContent).toContain('Build log line');
    expect(host.querySelector('.wf-fields')?.textContent).toContain('task-42');

    app?.unmount();
    mountTool(WaitForTool, tool('wf3', 'WaitFor', '{}', 'ok', {
      output: ['wait_status: timed_out\nwaited_ms: 60000\ntimeout_ms: 60000\n\n[still_running]\nactive_background_tasks: 2\ntask_id: t1\ndescription: Build app\ntask_id: t2\ndescription: Run tests'],
    }), 'zh');
    await settle();
    expect(host.textContent).toContain('等待超时');
    expect(host.textContent).toContain('Build app');
    expect(host.textContent).toContain('Run tests');
  });

  it('BackgroundTaskTool with an empty task list opens a card that says there are no tasks', async () => {
    mountTool(BackgroundTaskTool, tool('bg0', 'TaskList', '{"active_only":true}', 'ok', {
      output: ['active_background_tasks: 0'],
      defaultExpanded: true,
    }), 'zh');
    await settle();
    const row = host.querySelector('.tool-line')!;
    expect(row.classList.contains('expandable')).toBe(true);
    expect(row.classList.contains('open')).toBe(true);
    expect(host.querySelector('.tp .tp-body')?.textContent?.trim()).toBe('没有后台任务');
    expect(host.querySelector('.bt-list')).toBeNull();
  });

  it('BackgroundTaskTool still opens the raw text of a failed task call', async () => {
    mountTool(BackgroundTaskTool, tool('bg-err', 'TaskOutput', '{"task_id":"bash-1"}', 'error', {
      output: ['Task not found: bash-1'],
      defaultExpanded: true,
    }), 'zh');
    await settle();
    expect(host.querySelector('.tool-line')!.classList.contains('expandable')).toBe(true);
    expect(host.querySelector('.tp .op')?.textContent).toContain('Task not found: bash-1');
  });

  it('BackgroundTaskTool renders TaskOutput raw result text with section markers intact', async () => {
    const raw = [
      'task_id: bash-1234abcd',
      'output_status: snapshot',
      'waited_ms: 0',
      'timeout_ms: 0',
      '',
      '[old_output] (context before byte 40; already seen, do not treat as new)',
      'OLD_CONTEXT_LINE',
      '',
      '[new_output] (bytes 40..62, new since last check)',
      'NEW_DELTA_LINE',
    ].join('\n');
    mountTool(BackgroundTaskTool, tool('to-raw', 'TaskOutput', '{"task_id":"bash-1234abcd","timeout":0}', 'ok', { output: [raw] }));
    await settle();
    expect(host.textContent).toContain('output_status: snapshot');
    expect(host.textContent).toContain('[old_output] (context before byte 40; already seen, do not treat as new)');
    expect(host.textContent).toContain('OLD_CONTEXT_LINE');
    expect(host.textContent).toContain('[new_output] (bytes 40..62, new since last check)');
    expect(host.textContent).toContain('NEW_DELTA_LINE');
  });

  it('WebFetchTool shows URL host and error output', async () => {
    mountTool(WebFetchTool, tool('ft1', 'FetchURL', '{"url":"https://example.com/docs/api"}', 'error', { output: ['404 Not Found'] }));
    await settle();
    expect(host.textContent).toContain('example.com/docs');
    expect(host.textContent).toContain('404 Not Found');
  });
});

describe('task list panels', () => {
  const tasks: TaskItem[] = [
    { id: 'a1', kind: 'subagent', state: 'run', name: 'Explore', durationMs: 1500, agentId: 'agent-1', model: 'kimi-for-coding', thinkingEffort: 'high' },
    { id: 'a2', kind: 'subagent', state: 'run', name: 'Tests', durationMs: 3000, agentId: 'agent-2' },
    { id: 'a3', kind: 'subagent', state: 'cancelled', name: 'Deploy', durationMs: 100 },
  ];

  it.each([
    ['SubagentGrid', SubagentGrid, '.sg-cancel', '.s-cancelled [data-icon="stop"]'],
    ['TasksPane', TasksPane, '.tp-stop', '.tp-cancelled[data-icon="stop"]'],
  ] as const)('%s formats duration and model, disables cancelling rows and emits cancel', async (_name, component, stopSelector, cancelledSelector) => {
    const onCancel = vi.fn();
    const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: JSON.parse(JSON.stringify(messages)) });
    app = createApp({
      setup: () => () => h(component, { tasks, cancellingTaskIds: { a2: true }, onCancel }),
    });
    app.use(i18n);
    app.provide(IconResolverKey, (icon: string) => ({ render: () => h('svg', { 'data-icon': icon }) }));
    app.provide(panelApiKey, { openFile, openAgent });
    app.provide(ModelDisplayKey, (alias?: string) => alias?.toUpperCase());
    app.provide(SubagentEffortKey, (effort?: string) => effort ? `Effort:${effort}` : undefined);
    app.mount(host);
    await settle();

    expect(host.textContent).toContain('KIMI-FOR-CODING');
    expect(host.textContent).toContain('Effort:high');
    expect(host.textContent).toContain('1s');
    expect(host.querySelector(cancelledSelector)).not.toBeNull();

    const buttons = host.querySelectorAll<HTMLButtonElement>(stopSelector);
    expect(buttons[0]!.disabled).toBe(false);
    expect(buttons[1]!.disabled).toBe(true);
    buttons[1]!.click();
    expect(onCancel).not.toHaveBeenCalled();
    buttons[0]!.click();
    expect(onCancel).toHaveBeenCalledExactlyOnceWith('a1');
  });
});
