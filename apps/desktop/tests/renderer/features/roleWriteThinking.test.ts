// @vitest-environment jsdom
import { createApp, h, nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { props: ['text'], template: '<div class="md">{{ text }}</div>' },
  createHistoryImageCache: () => ({}),
  HistoryImageCacheKey: Symbol('historyImageCache'),
}));

import type { AppModel } from '../../../src/renderer/core/api';
import type { ToolCall } from '../../../src/renderer/core/client/types';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { modelsStore, projectsStore, sessionsStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';
import { createKimiI18n } from '../../../src/renderer/i18n';
import RoleWriteTool from '../../../src/renderer/features/chat/tool-calls/RoleWriteTool.vue';

const mounted: (() => void)[] = [];

const MODELS: AppModel[] = [
  { id: 'kimi/k2-flash', provider: 'kimi', model: 'k2-flash', displayName: 'K3.2 Flash', maxContextSize: 131072, capabilities: ['thinking'] },
  { id: 'openai/gpt-6.3-astra', provider: 'openai', model: 'gpt-6.3-astra', displayName: 'GPT 6.3 Astra', maxContextSize: 131072, capabilities: ['thinking'] },
  { id: 'kimi/k3', provider: 'kimi', model: 'k3', displayName: 'K3', maxContextSize: 131072, capabilities: ['thinking'] },
];

function roleWrite(changes: { field: string; before?: string; after?: string }[], name = '开发'): ToolCall {
  return {
    id: `rw-${Math.random().toString(36).slice(2, 9)}`,
    name: 'RoleWrite',
    arg: JSON.stringify({ role: name }),
    status: 'ok',
    resultText: JSON.stringify({ role_id: name, name, created: false, changes }),
  };
}

async function expanded(tool: ToolCall, locale: 'zh' | 'en' = 'zh'): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(RoleWriteTool, { tool }) });
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  mounted.push(() => {
    app.unmount();
    host.remove();
  });
  const toggle = host.querySelector<HTMLElement>('.act-toggle') ?? host.querySelector<HTMLElement>('[aria-expanded]');
  expect(toggle, 'expandable role line').not.toBeNull();
  toggle!.click();
  await nextTick();
  return host;
}

const words = (text: string | null | undefined): string => (text ?? '').replaceAll(/\s+/g, ' ').trim();
const listText = (host: HTMLElement): string[] =>
  [...host.querySelectorAll('.role-lists > span, .role-lists p')].map((el) => words(el.textContent));

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  initClientApi(createFakeKimiWebApi({}, { projects: true }));
  sessionsStore().activeSessionId = 's1';
  sessionsStore().sessions = [{ id: 's1', projectId: 'p1', cwd: '/work' }] as never;
  projectActions().setSessionThreads('s1', []);
  modelsStore().setModels(MODELS);
});

afterEach(() => {
  while (mounted.length > 0) mounted.pop()!();
  modelsStore().setModels([]);
  projectsStore().detailById = {};
  projectActions().resetProjects();
  sessionsStore().activeSessionId = null;
  sessionsStore().sessions = [];
  resetClientApi();
  vi.unstubAllGlobals();
});

describe('RoleWrite expanded model and thinking changes', () => {
  it('shows the configured range next to a switched model like the GPT 6.3 Astra screenshot batch', async () => {
    const changes = [{ field: 'models', before: 'kimi/k2-flash · high', after: 'openai/gpt-6.3-astra · medium–xhigh' }];
    const zh = await expanded(roleWrite(changes, '开发'), 'zh');
    expect(listText(zh)).toEqual(['模型', '移除了 K3.2 Flash', '添加了 GPT 6.3 Astra（Medium–Xhigh）']);

    const en = await expanded(roleWrite(changes, '开发'), 'en');
    expect(listText(en)).toEqual(['Models', 'Removed K3.2 Flash', 'Added GPT 6.3 Astra (Medium–Xhigh)']);
  });

  it('shows a single level, omits parens when level is absent, and handles multi-model changes', async () => {
    const single = await expanded(roleWrite([{ field: 'models', before: 'kimi/k2-flash · high', after: 'openai/gpt-6.3-astra · medium' }]), 'zh');
    expect(listText(single)).toEqual(['模型', '移除了 K3.2 Flash', '添加了 GPT 6.3 Astra（Medium）']);

    const noLevel = await expanded(roleWrite([{ field: 'models', before: 'kimi/k2-flash', after: 'openai/gpt-6.3-astra' }]), 'zh');
    expect(listText(noLevel)).toEqual(['模型', '移除了 K3.2 Flash', '添加了 GPT 6.3 Astra']);
    expect(noLevel.textContent).not.toContain('undefined');

    const multi = await expanded(roleWrite([
      { field: 'models', before: 'kimi/k3 · low–high\nkimi/k2-flash · medium', after: 'openai/gpt-6.3-astra · medium–xhigh\nkimi/k2-flash · max' },
    ]), 'en');
    expect(listText(multi)).toEqual([
      'Models',
      'Removed K3',
      'Added GPT 6.3 Astra (Medium–Xhigh)',
      'K3.2 Flash (Medium → Max)',
      'Model order: GPT 6.3 Astra, K3.2 Flash',
    ]);
  });

  it('shows old to new range on a kept model whose range changed, tolerating missing old range', async () => {
    const zh = await expanded(roleWrite([{ field: 'models', before: 'openai/gpt-6.3-astra · medium–high', after: 'openai/gpt-6.3-astra · medium–xhigh' }]), 'zh');
    expect(listText(zh)).toEqual(['模型', 'GPT 6.3 Astra（Medium–High → Medium–Xhigh）']);

    const missingOld = await expanded(roleWrite([{ field: 'models', before: 'openai/gpt-6.3-astra', after: 'openai/gpt-6.3-astra · high' }]), 'en');
    expect(listText(missingOld)).toEqual(['Models', 'GPT 6.3 Astra (— → High)']);
  });

  it('shows old → new for a thinking-only change using formatted level labels, with graceful missing values', async () => {
    const zh = await expanded(roleWrite([{ field: 'thinking', before: 'high', after: 'xhigh' }]), 'zh');
    expect(listText(zh)).toEqual(['思考强度', 'High → Xhigh']);
    expect(zh.querySelector('.role-change')).toBeNull();

    const off = await expanded(roleWrite([{ field: 'thinking', before: 'high', after: 'off' }]), 'zh');
    expect(listText(off)).toEqual(['思考强度', 'High → 关闭']);

    const en = await expanded(roleWrite([{ field: 'thinking', before: 'high', after: 'off' }]), 'en');
    expect(listText(en)).toEqual(['Effort', 'High → Off']);

    const missingBefore = await expanded(roleWrite([{ field: 'thinking', after: 'high' }]), 'zh');
    expect(listText(missingBefore)).toEqual(['思考强度', 'High']);
    const missingAfter = await expanded(roleWrite([{ field: 'thinking', before: 'high' }]), 'zh');
    expect(listText(missingAfter)).toEqual(['思考强度', 'High → —']);
  });

  it('handles legacy short-form model and thinking changes without raw ids or character diffs', async () => {
    const host = await expanded(roleWrite([
      { field: 'model', before: 'kimi/k2-flash', after: 'openai/gpt-6.3-astra' },
      { field: 'thinking', before: 'medium', after: 'high' },
    ]), 'zh');
    expect(host.querySelector('.role-change')).toBeNull();
    expect(listText(host)).toEqual(['模型', '移除了 K3.2 Flash', '添加了 GPT 6.3 Astra（High）']);

    const modelOnly = await expanded(roleWrite([{ field: 'model', before: 'kimi/k3', after: 'openai/gpt-6.3-astra' }]), 'en');
    expect(listText(modelOnly)).toEqual(['Models', 'Removed K3', 'Added GPT 6.3 Astra']);
  });
});
