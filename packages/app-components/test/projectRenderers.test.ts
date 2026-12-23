// @vitest-environment jsdom
import { createApp, h, nextTick, type Component } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { OpenThreadLinkKey } from '@moonshot-ai/app-core/contracts';
import { modelsStore, projectsStore, sessionsStore } from '@moonshot-ai/app-client/stores';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import ProjectMessageStrip from '../src/chat/ProjectMessageStrip.vue';
import ForwardMessageTool from '../src/chat/tool-calls/ForwardMessageTool.vue';
import SendMessageTool from '../src/chat/tool-calls/SendMessageTool.vue';
import TurnProgressTool from '../src/chat/tool-calls/TurnProgressTool.vue';
import WrapUpTool from '../src/chat/tool-calls/WrapUpTool.vue';
import ProjectThreadTool from '../src/chat/tool-calls/ProjectThreadTool.vue';
import QuestionCard from '../src/chat/QuestionCard.vue';

vi.mock('@moonshot-ai/app-markdown', () => ({
  Markdown: {
    props: ['text'],
    template: '<div class="md-stub">{{ text }}</div>',
  },
}));

const mountedApps: Array<{ unmount: () => void; host: HTMLElement }> = [];

function mountComponent(
  component: Component,
  props: Record<string, unknown>,
  options?: { locale?: 'en' | 'zh'; onOpenThread?: (id: string) => void },
): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const app = createApp({ render: () => h(component, props) });
  app.use(createKimiI18n({ locale: options?.locale ?? 'en' }));
  if (options?.onOpenThread) {
    app.provide(OpenThreadLinkKey, () => options.onOpenThread);
  }
  app.mount(host);
  mountedApps.push({ unmount: () => app.unmount(), host });
  return host;
}

afterEach(() => {
  while (mountedApps.length > 0) {
    const entry = mountedApps.pop()!;
    entry.unmount();
    entry.host.remove();
  }
  projectsStore().resetProjects();
  sessionsStore().activeSessionId = null;
});

describe('Projects Beta renderers', () => {
  it('renders incoming project_message as collapsible strip with clickable sender', async () => {
    sessionsStore().activeSessionId = 's1';
    projectsStore().setSessionThreads('s1', [
      {
        id: 'thread_fe',
        title: 'Frontend UI',
        brief: 'Build UI',
        status: 'working',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const opened: string[] = [];
    const host = mountComponent(
      ProjectMessageStrip,
      {
        text: '[Message from Frontend UI]\nDone building panels',
        message: {
          fromAgentId: 'thread_fe',
          fromLabel: 'Frontend UI',
          summary: 'Panels ready',
          delivery: 'steer',
        },
      },
      { locale: 'zh', onOpenThread: (id) => opened.push(id) },
    );
    await nextTick();

    expect(host.textContent).toContain('来自 · Frontend UI');
    expect(host.textContent).toContain('插话');
    expect(host.textContent).toContain('Panels ready');
    host.querySelector<HTMLButtonElement>('.pms-sender-link')?.click();
    expect(opened).toEqual(['thread_fe']);
  });

  it('renders SendMessage, TurnProgress, WrapUp, and ThreadCreate with display names', async () => {
    sessionsStore().activeSessionId = 's1';
    projectsStore().setSessionThreads('s1', [
      {
        id: 'thread_fe',
        title: 'Frontend UI',
        brief: 'Build UI',
        status: 'working',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    modelsStore().models = [
      {
        id: 'kimi-k2.5',
        provider: 'managed:kimi-code',
        model: 'kimi-k2.5',
        displayName: 'Kimi K2.5',
        maxContextSize: 200000,
        supportEfforts: ['low', 'medium', 'high'],
      },
    ];
    const opened: string[] = [];

    const sendTool: ToolCall = {
      id: 'tc_1',
      name: 'SendMessage',
      arg: JSON.stringify({ to: 'thread_fe', summary: 'Check layout', message: 'Please align header', delivery: 'steer' }),
      status: 'ok',
    };
    const sendHost = mountComponent(
      SendMessageTool,
      { tool: sendTool },
      { locale: 'en', onOpenThread: (id) => opened.push(id) },
    );
    await nextTick();
    expect(sendHost.textContent).toContain('Frontend UI');
    expect(sendHost.textContent).toContain('Steer');
    expect(sendHost.textContent).toContain('Check layout');
    sendHost.querySelector<HTMLButtonElement>('.sm-target-link')?.click();
    expect(opened).toEqual(['thread_fe']);

    const progressTool: ToolCall = {
      id: 'tc_2',
      name: 'TurnProgress',
      arg: JSON.stringify({
        steps: [
          { content: 'Read schema', status: 'completed' },
          { content: 'Write routes', status: 'in_progress' },
        ],
      }),
      status: 'running',
    };
    const progressHost = mountComponent(TurnProgressTool, { tool: progressTool }, { locale: 'en' });
    await nextTick();
    expect(progressHost.textContent).toContain('1/2 steps');
    expect(progressHost.textContent).toContain('Write routes');

    const wrapTool: ToolCall = {
      id: 'tc_3',
      name: 'WrapUp',
      arg: JSON.stringify({ recap: 'Finished API routes', ask: 'Should we run migration?' }),
      status: 'ok',
    };
    const wrapHost = mountComponent(WrapUpTool, { tool: wrapTool }, { locale: 'en' });
    await nextTick();
    expect(wrapHost.textContent).toContain('Finished API routes');
    expect(wrapHost.textContent).toContain('Should we run migration?');

    const createTool: ToolCall = {
      id: 'tc_4',
      name: 'ThreadCreate',
      arg: JSON.stringify({ title: 'API Worker', brief: 'Build endpoints', model: 'kimi-k2.5', thinking: 'high' }),
      resultText: JSON.stringify({ thread_id: 'thread_api', title: 'API Worker' }),
      status: 'ok',
    };
    const createHost = mountComponent(
      ProjectThreadTool,
      { tool: createTool },
      { locale: 'en', onOpenThread: (id) => opened.push(id) },
    );
    await nextTick();
    expect(createHost.textContent).toContain('API Worker');
    expect(createHost.textContent).toContain('Kimi K2.5');
    expect(createHost.textContent).not.toContain('kimi-k2.5');
  });

  it('renders recommended badge and source thread badge on QuestionCard', async () => {
    const host = mountComponent(
      QuestionCard,
      {
        sourceThreadTitle: 'Database Schema',
        question: {
          questionId: 'q_1',
          sessionId: 's1',
          agentId: 'thread_db',
          questions: [
            {
              id: 'db',
              question: 'Choose migration strategy?',
              options: [
                { id: 'a', label: 'Online zero-downtime', recommended: true },
                { id: 'b', label: 'Maintenance window' },
              ],
            },
          ],
        },
      },
      { locale: 'zh' },
    );
    await nextTick();

    expect(host.textContent).toContain('来自线程 · Database Schema');
    expect(host.textContent).toContain('推荐');
  });

  it('renders ForwardMessageTool and forwarded/pending ProjectMessageStrip variants distinctly', async () => {
    sessionsStore().activeSessionId = 's1';
    projectsStore().setSessionThreads('s1', [
      {
        id: 'thread_api',
        title: 'API Worker',
        brief: 'Build API',
        status: 'working',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ]);
    const opened: string[] = [];

    const forwardCall: ToolCall = {
      id: 'tc_fwd',
      name: 'ForwardMessage',
      arg: JSON.stringify({
        to: 'thread_api',
        note: 'Focus on pagination params',
        delivery: 'queue',
      }),
      resultText: JSON.stringify({
        forwarded: true,
        summary: 'Forwarded user message: Add cursor pagination to /api/v1/items',
      }),
      status: 'ok',
    };
    const forwardHost = mountComponent(
      ForwardMessageTool,
      { tool: forwardCall },
      { locale: 'zh', onOpenThread: (id) => opened.push(id) },
    );
    await nextTick();
    expect(forwardHost.textContent).toContain('原样转发');
    expect(forwardHost.textContent).toContain('API Worker');
    expect(forwardHost.textContent).toContain('Focus on pagination params');
    forwardHost.querySelector<HTMLButtonElement>('.fm-target-link')?.click();
    expect(opened).toEqual(['thread_api']);

    const stripHost = mountComponent(
      ProjectMessageStrip,
      {
        text: '[Forwarded user message from Coordinator]\n[Coordinator note: Focus on pagination params]\nAdd cursor pagination to /api/v1/items',
        message: {
          fromAgentId: 'main',
          fromLabel: 'Coordinator',
          summary: 'Add cursor pagination',
          delivery: 'queue',
          forwarded: true,
          note: 'Focus on pagination params',
          pending: true,
        },
      },
      { locale: 'zh' },
    );
    await nextTick();
    expect(stripHost.querySelector('.pms-strip.pms-strip--forwarded.pms-strip--pending')).not.toBeNull();
    expect(stripHost.textContent).toContain('原样转发');
    expect(stripHost.textContent).toContain('待处理');
    expect(stripHost.textContent).toContain('Focus on pagination params');
  });
});

const AGENT_CORE_THREAD_REPORT_HEADLINES = {
  working: 'Thread "Frontend UI" (thread_fe) finished its turn (status: working).',
  waiting_on_you: 'Thread "Frontend UI" (thread_fe) finished its turn (status: waiting_on_you).',
  idle: 'Thread "Frontend UI" (thread_fe) finished its turn (status: idle).',
  done: 'Thread "Frontend UI" (thread_fe) finished its turn (status: done).',
} as const;

function threadReportProps(headline: string, fromAgentId = 'thread_fe'): Record<string, unknown> {
  return {
    text: `[Message from Frontend UI — Panels ready]\n\n${headline}\n\nPanels ready and tested.`,
    message: { fromAgentId, fromLabel: 'Frontend UI', summary: 'Panels ready', delivery: 'turn' },
  };
}

describe('Projects Beta thread auto-report', () => {
  const zhStatus = { working: '进行中', waiting_on_you: '等待你处理', idle: '空闲', done: '已完成' } as const;
  const enStatus = { working: 'Working', waiting_on_you: 'Waiting on you', idle: 'Idle', done: 'Done' } as const;

  for (const status of Object.keys(AGENT_CORE_THREAD_REPORT_HEADLINES) as Array<keyof typeof AGENT_CORE_THREAD_REPORT_HEADLINES>) {
    it(`shows the ${status} report in Chinese and English`, async () => {
      const zhHost = mountComponent(ProjectMessageStrip, threadReportProps(AGENT_CORE_THREAD_REPORT_HEADLINES[status]), {
        locale: 'zh',
      });
      const enHost = mountComponent(ProjectMessageStrip, threadReportProps(AGENT_CORE_THREAD_REPORT_HEADLINES[status]), {
        locale: 'en',
      });
      await nextTick();

      expect(zhHost.querySelector('.pms-report')?.textContent).toBe(
        `线程「Frontend UI」（thread_fe）已结束本轮（状态：${zhStatus[status]}）。`,
      );
      expect(zhHost.textContent).not.toContain('finished its turn');
      expect(zhHost.querySelector('.md-stub')?.textContent).toBe('Panels ready and tested.');
      expect(enHost.querySelector('.pms-report')?.textContent).toBe(
        `Thread "Frontend UI" (thread_fe) finished its turn (status: ${enStatus[status]}).`,
      );
    });
  }

  it('updates a report already on screen when the language changes', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const i18n = createKimiI18n({ locale: 'en' });
    const app = createApp({ render: () => h(ProjectMessageStrip, threadReportProps(AGENT_CORE_THREAD_REPORT_HEADLINES.idle)) });
    app.use(i18n);
    app.mount(host);
    mountedApps.push({ unmount: () => app.unmount(), host });
    await nextTick();
    expect(host.querySelector('.pms-report')?.textContent).toContain('finished its turn (status: Idle)');

    (i18n.global.locale as unknown as { value: string }).value = 'zh';
    await nextTick();
    expect(host.querySelector('.pms-report')?.textContent).toBe('线程「Frontend UI」（thread_fe）已结束本轮（状态：空闲）。');
  });

  it('shows unrecognised or mismatched text unchanged', async () => {
    const unknownStatus = mountComponent(
      ProjectMessageStrip,
      threadReportProps('Thread "Frontend UI" (thread_fe) finished its turn (status: paused).'),
      { locale: 'zh' },
    );
    const otherThread = mountComponent(
      ProjectMessageStrip,
      threadReportProps(AGENT_CORE_THREAD_REPORT_HEADLINES.idle, 'thread_other'),
      { locale: 'zh' },
    );
    const plain = mountComponent(ProjectMessageStrip, threadReportProps('Thread "Frontend UI" is still running.'), {
      locale: 'zh',
    });
    await nextTick();

    for (const host of [unknownStatus, otherThread, plain]) {
      expect(host.querySelector('.pms-report')).toBeNull();
      expect(host.querySelector('.md-stub')?.textContent).toContain('Thread "Frontend UI"');
    }
  });
});
