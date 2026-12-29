// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import type { ToolCall } from '../../../src/renderer/core/client/types';
import AgentTool from '../../../src/renderer/features/chat/tool-calls/AgentTool.vue';

const DESCRIPTION = '分析 renderer 分层与巨型组件';

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

function mount(target: ToolCall, locale: 'en' | 'zh' = 'zh'): HTMLElement {
  app = createApp({ render: () => h(AgentTool, { tool: target }) });
  app.use(createKimiI18n({ locale }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  return host;
}

function runningCall(arg: string): ToolCall {
  return reactive({ id: 'Agent_20', name: 'Agent', arg, status: 'running' } as ToolCall);
}

describe('agent tool streaming arguments', () => {
  it('shows the description, subagent type, and background headline while the prompt is still streaming', async () => {
    const target = runningCall('');
    const root = mount(target);

    target.arg = `{"description":"${DESCRIPTION}","subagent_type":"explore","run_in_background":true,"prompt":"你是只读代码审计员，分析`;
    await nextTick();

    expect(root.querySelector('.tl-name')!.textContent).toBe('后台 Agent');
    expect(root.querySelector('.ag-title')!.textContent).toBe(DESCRIPTION);
    expect(root.querySelector('.ag-model')!.textContent).toBe('explore');
  });

  it('shows the description as soon as its own string closes', async () => {
    const target = runningCall(`{"description":"${DESCRIPTION}","subagent_type":"exp`);
    const root = mount(target, 'en');

    expect(root.querySelector('.ag-title')!.textContent).toBe(DESCRIPTION);
  });
});
