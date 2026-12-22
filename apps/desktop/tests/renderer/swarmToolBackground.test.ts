// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type App, type Ref } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('vue-i18n', async (importActual) => {
  const actual = await importActual<typeof import('vue-i18n')>();
  return {
    ...actual,
    useI18n: () => ({
      t: (key: string) => key,
      te: () => true,
    }),
  };
});

import { SwarmTool } from '@moonshot-ai/app-components';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import { ModelDisplayKey, ResolveSwarmMembersKey } from '@moonshot-ai/app-client/contracts';
import { panelApiKey, type PanelApi } from '@moonshot-ai/app-client/panel';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import type { SwarmMember } from '@moonshot-ai/app-core/client';

let app: App | null = null;
let host: HTMLDivElement;
let counter = 0;

function mountSwarm(options: {
  tool: Partial<ToolCall>;
  members?: SwarmMember[];
  modelDisplay?: (alias: string | undefined) => string | undefined;
  panelApi?: PanelApi;
}): { tool: Ref<ToolCall>; members: Ref<SwarmMember[]> } {
  counter += 1;
  const tool = ref<ToolCall>({
    id: `call_swarm_${String(counter)}`,
    name: 'AgentSwarm',
    arg: JSON.stringify({
      description: 'Ship feature',
      tasks: [
        { prompt: 'Build the API', description: 'Backend', subagent_type: 'coder', model: 'alias/fast' },
        { prompt: 'Audit security', description: 'Security', subagent_type: 'explore', model: 'alias/pro' },
      ],
    }),
    status: 'ok',
    output: ['Agent swarm "Ship feature" started in the background (2 subagents queued/launching).'],
    ...options.tool,
  }) as Ref<ToolCall>;
  const members = ref<SwarmMember[]>(options.members ?? []);

  host = document.createElement('div');
  document.body.append(host);
  app = createApp({ render: () => h(SwarmTool as never, { tool: tool.value }) });
  app.provide(IconResolverKey, (name: string) =>
    defineComponent({ setup: () => () => h('svg', { 'data-icon': name }) }),
  );
  app.provide(ResolveSwarmMembersKey, () => members.value);
  if (options.modelDisplay) app.provide(ModelDisplayKey, options.modelDisplay);
  if (options.panelApi) app.provide(panelApiKey, options.panelApi);
  app.mount(host);
  return { tool, members };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  app?.unmount();
  app = null;
  host?.remove();
});

describe('background SwarmTool card', () => {
  it('stays running after detach and shows planned per-member type and model until members settle', async () => {
    const { members } = mountSwarm({
      tool: {},
      modelDisplay: (alias) => (alias === 'alias/fast' ? 'Fast' : alias === 'alias/pro' ? 'Pro' : undefined),
    });

    expect(host.querySelector('.sw-count')?.textContent).toBe('0 / 2');
    expect(host.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('running');
    expect(Array.from(host.querySelectorAll('.sw-meta')).map((el) => el.textContent)).toEqual([
      'coder · Fast',
      'explore · Pro',
    ]);
    expect(Array.from(host.querySelectorAll('.sw-state')).map((el) => el.textContent?.trim())).toEqual([
      'tools.swarm.phaseQueued',
      'tools.swarm.phaseQueued',
    ]);

    members.value = [
      { id: 'agent-1', agentId: 'agent-1', name: 'Backend', phase: 'working', subagentType: 'coder', model: 'alias/fast', swarmIndex: 1 },
      { id: 'agent-2', agentId: 'agent-2', name: 'Security', phase: 'completed', text: 'Clean', subagentType: 'explore', model: 'alias/pro', swarmIndex: 2 },
    ];
    await nextTick();
    expect(host.querySelector('.sw-count')?.textContent).toBe('1 / 2');
    expect(host.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe('running');

    members.value = [
      { id: 'agent-1', agentId: 'agent-1', name: 'Backend', phase: 'completed', text: 'API built', subagentType: 'coder', model: 'alias/fast', swarmIndex: 1 },
      { id: 'agent-2', agentId: 'agent-2', name: 'Security', phase: 'completed', text: 'Clean', subagentType: 'explore', model: 'alias/pro', swarmIndex: 2 },
    ];
    await nextTick();
    expect(host.querySelector('.sw-count')?.textContent).toBe('2 / 2');
    expect(Array.from(host.querySelectorAll('.sw-state')).map((el) => el.textContent?.trim())).toEqual([
      'tools.swarm.phaseCompleted',
      'tools.swarm.phaseCompleted',
    ]);
  });

  it('shows cancelled aggregate status when members are stopped without failures', () => {
    mountSwarm({
      tool: {},
      members: [
        { id: 'a1', agentId: 'a1', name: 'One', phase: 'completed', text: 'done', swarmIndex: 1 },
        { id: 'a2', agentId: 'a2', name: 'Two', phase: 'cancelled', swarmIndex: 2 },
      ],
    });

    expect(host.querySelector('.tl-status')?.classList.contains('cancelled')).toBe(true);
    expect(host.querySelector('.sw-count')?.textContent).toBe('2 / 2');
  });

  it('opens the subagent detail panel with agentId when a member row is clicked', () => {
    const openAgent = vi.fn();
    mountSwarm({
      tool: {},
      members: [
        { id: 'a1', agentId: 'agent-live-7', name: 'Live member', phase: 'working', swarmIndex: 1 },
      ],
      panelApi: { openAgent } as unknown as PanelApi,
    });

    const button = host.querySelector<HTMLButtonElement>('button.sw-row');
    expect(button).not.toBeNull();
    button!.click();

    expect(openAgent.mock.calls).toEqual([['agent-live-7']]);
  });

  it('expands inline error detail for a failed member without an agentId', async () => {
    mountSwarm({
      tool: {},
      members: [
        { id: 'm1', name: 'Failed before start', phase: 'failed', stopReason: 'Out of model quota', swarmIndex: 1 },
      ],
    });

    const button = host.querySelector<HTMLButtonElement>('button.sw-row');
    expect(button).not.toBeNull();
    button!.click();
    await nextTick();

    expect(host.querySelector('.sw-body')?.textContent).toBe('Out of model quota');
  });

  it('renders preflight failure output with error state', () => {
    mountSwarm({
      tool: {
        status: 'error',
        output: ['Invalid model "nope". Available models: fast.'],
      },
    });

    expect(host.querySelector('.tool-line')?.classList.contains('err')).toBe(true);
    expect(host.querySelector('.sw-fallback')?.textContent).toBe('Invalid model "nope". Available models: fast.');
    expect(host.querySelectorAll('.sw-row')).toHaveLength(0);
  });
});
