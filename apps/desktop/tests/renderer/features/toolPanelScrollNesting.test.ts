// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import BashTool from '../../../src/renderer/features/chat/tool-calls/BashTool.vue';
import GenericTool from '../../../src/renderer/features/chat/tool-calls/GenericTool.vue';
import type { ToolCall } from '../../../src/renderer/core/client/types';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

const toolPanelCss = readFileSync(resolve(__dirname, '../../../src/renderer/features/chat/tool-calls/toolPanel.css'), 'utf8');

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

function mount(component: unknown, tool: Partial<ToolCall>): HTMLElement {
  app = createApp({ render: () => h(component as never, { tool }) });
  app.use(createKimiI18n({ locale: 'zh' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('span', { 'data-icon': name }) }));
  app.mount(host);
  return host;
}

describe('single vertical scroll surface per tool panel body', () => {
  it('disables inner OutputPanel max-height and overflow inside a scrollable ToolPanel body', () => {
    expect(toolPanelCss).toMatch(/\.tp-body\.scroll\s+\.op\s*\{[^}]*max-height:\s*none;[^}]*overflow:\s*visible;/);
  });

  it('scrolls each Bash section in its panel body, with the output only scrolling sideways', async () => {
    const root = mount(BashTool, {
      id: 'b1',
      name: 'Bash',
      arg: JSON.stringify({ command: 'ls -la' }),
      status: 'ok',
      output: Array.from({ length: 40 }, (_, i) => `line ${i}`),
    } as ToolCall);
    await nextTick();
    root.querySelector<HTMLElement>('.tl-head')!.click();
    await nextTick();
    expect(root.querySelector('.bash-sec--cmd > .tp-body.scroll > .bash-cmd')).not.toBeNull();
    expect(root.querySelector('.bash-sec--out > .tp-body.scroll > .op')).not.toBeNull();
  });

  it('renders GenericTool composite content inside the scrolling panel body', async () => {
    const root = mount(GenericTool, {
      id: 'g1',
      name: 'mcp__plugin-kimi-cu_mac__js',
      arg: JSON.stringify({ code: 'var apps = await cua.listApps();', title: 'list apps' }),
      status: 'ok',
      output: Array.from({ length: 40 }, (_, i) => `line ${i}`),
    } as ToolCall);
    await nextTick();
    root.querySelector<HTMLElement>('.tl-head')!.click();
    await nextTick();
    expect(root.querySelector('.tp-body.scroll .op')).not.toBeNull();
  });
});
