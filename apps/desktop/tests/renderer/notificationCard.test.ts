import { createSSRApp, defineComponent, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('vue-i18n', async (importActual) => {
  const actual = await importActual<typeof import('vue-i18n')>();
  return {
    ...actual,
    useI18n: () => ({
      t: (key: string, named?: Record<string, unknown>) => (named ? `${key}(${JSON.stringify(named)})` : key),
      te: () => true,
      locale: { value: 'zh-CN' },
    }),
  };
});

import { NotificationCard } from '@moonshot-ai/app-components';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { TaskNotification } from '@moonshot-ai/app-core/client/types';

async function renderCard(n: TaskNotification): Promise<string> {
  const app = createSSRApp({ render: () => h(NotificationCard as never, { items: [n] }) });
  app.provide(IconResolverKey, (name: string) =>
    defineComponent({ setup: () => () => h('svg', { 'data-icon': name }) }),
  );
  return renderToString(app);
}

function base(over: Partial<TaskNotification>): TaskNotification {
  return {
    id: 'task:1:completed',
    type: 'task.completed',
    sourceKind: 'background_task',
    sourceId: 'agentswarm-abc',
    title: 'Background agent completed',
    severity: 'info',
    body: 'Wall time: 10s\nBatch completed.',
    raw: '{}',
    ...over,
  };
}

describe('NotificationCard sender labels for swarm batch notifications', () => {
  it('labels swarm batch completion as a background Agent with robot icon', async () => {
    const html = await renderCard(base({}));
    expect(html).toContain('conversation.notification.senderShort.subagent');
    expect(html).toContain('conversation.notification.sentBy.subagent');
    expect(html).toContain('data-icon="robot"');
  });

  it('labels process completion as a background Bash with terminal icon', async () => {
    const html = await renderCard(base({
      title: 'Background process completed',
      body: 'Wall time: 2s\nBuild completed.',
      sourceId: 'bash-1',
      id: 'task:bash-1:completed',
    }));
    expect(html).toContain('conversation.notification.senderShort.task');
    expect(html).toContain('data-icon="terminal"');
  });
});
