// @vitest-environment jsdom
import { createApp, h, nextTick, type Component } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { props: ['text'], template: '<div class="md">{{ text }}</div>' },
  createHistoryImageCache: () => ({}),
  HistoryImageCacheKey: Symbol('historyImageCache'),
}));

vi.mock('../../../src/renderer/client/client', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    useKimiWebClient: () => ({
      experimentalFlags: vue.ref({}),
      activeSessionId: vue.ref('s1'),
      resolveImageUrl: (src: string) => src,
      skills: vue.ref([]),
      notify: vi.fn(),
    }),
  };
});

import type { AppModel } from '../../../src/renderer/core/api';
import type { ToolCall } from '../../../src/renderer/core/client/types';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client';
import { modelsStore, projectsStore, sessionsStore } from '../../../src/renderer/client/stores';
import { createFakeKimiWebApi, atlasProjectFixture } from '../../../src/renderer/client/testing';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';
import { createKimiI18n } from '../../../src/renderer/i18n';
import ProjectTool from '../../../src/renderer/features/chat/tool-calls/ProjectTool.vue';
import { resolveToolRenderer } from '../../../src/renderer/features/chat/tool-calls/toolRegistry';

const fixture = atlasProjectFixture();
const mounted: (() => void)[] = [];

const model: AppModel = {
  id: 'managed/kimi-k3.2',
  provider: 'managed',
  model: 'kimi-k3.2',
  displayName: 'Kimi K3.2',
  maxContextSize: 131072,
  capabilities: ['tool_use'],
};

function configureCall(arg: Record<string, unknown> | string, overrides: Partial<ToolCall> = {}): ToolCall {
  return {
    id: `tc-${Math.random().toString(36).slice(2, 9)}`,
    name: 'ThreadConfigure',
    arg: typeof arg === 'string' ? arg : JSON.stringify(arg),
    status: 'ok',
    ...overrides,
  };
}

function show(tool: ToolCall, locale: 'en' | 'zh' = 'zh') {
  const renderer: Component = resolveToolRenderer(tool);
  expect(renderer).toBe(ProjectTool);
  const host = document.createElement('div');
  document.body.append(host);
  const app = createApp({ render: () => h(renderer, { tool }) });
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  mounted.push(() => {
    app.unmount();
    host.remove();
  });
  return host;
}

const lineText = (host: HTMLElement): string => (host.querySelector('.tl-head')?.textContent ?? '').replaceAll(/\s+/g, ' ').trim();

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  initClientApi(createFakeKimiWebApi({}, { projects: true }));
  sessionsStore().activeSessionId = fixture.sessionId;
  sessionsStore().sessions = [{ id: fixture.sessionId, projectId: fixture.detail.id, cwd: '/work' }] as never;
  projectsStore().detailById = { [fixture.detail.id]: fixture.detail };
  projectActions().setSessionThreads(fixture.sessionId, fixture.threads);
  modelsStore().setModels([model]);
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

describe('ThreadConfigure line summary', () => {
  it('says mark-as-done with existing status names for the batch in the screenshot, in Chinese and English', () => {
    const titles = [
      '总结飞书妙记会议内容',
      '本地合并 agent/1229-25bc 到 feat/tower-projects',
      '直接实现 ISS-1681 与 ISS-1644 修复并提交',
      '重启 dev:desktop 验证悬停卡片',
    ];
    for (const [index, title] of titles.entries()) {
      const call = configureCall({ thread_id: `thread-${index}`, status: 'done' }, {
        resultText: JSON.stringify({ thread_id: `thread-${index}`, title, status: 'done' }),
      });
      expect(lineText(show(call, 'zh'))).toBe(`标为已完成 · ${title}`);
      expect(lineText(show(call, 'en'))).toBe(`Set to Done · ${title}`);
    }
  });

  it('uses the existing status labels for idle and waiting_on_you', () => {
    const named = (status: string) => configureCall({ thread_id: 't1', status }, { resultText: JSON.stringify({ thread_id: 't1', title: '总结飞书妙记会议内容' }) });
    expect(lineText(show(named('idle'), 'zh'))).toBe('标为空闲 · 总结飞书妙记会议内容');
    expect(lineText(show(named('waiting_on_you'), 'zh'))).toBe('标为等你处理 · 总结飞书妙记会议内容');
    expect(lineText(show(named('waiting_on_you'), 'en'))).toBe('Set to Waiting on you · 总结飞书妙记会议内容');
  });

  it('summarizes rename, model, effort, role, role note and tool permissions without dumping raw values', () => {
    const titled = (arg: Record<string, unknown>, title = '总结飞书妙记会议内容') =>
      configureCall({ thread_id: 't1', ...arg }, { resultText: JSON.stringify({ thread_id: 't1', title }) });
    expect(lineText(show(titled({ title: '新的标题' }, '新的标题')))).toBe('重命名 · 新的标题');
    expect(lineText(show(titled({ model: 'managed/kimi-k3.2' })))).toBe('换用 Kimi K3.2 · 总结飞书妙记会议内容');
    expect(lineText(show(titled({ model: 'managed/kimi-k3.2' }), 'en'))).toBe('Switched model to Kimi K3.2 · 总结飞书妙记会议内容');

    expect(lineText(show(titled({ thinking: 'high' }), 'zh'))).toBe('思考强度调为 High · 总结飞书妙记会议内容');
    expect(lineText(show(titled({ thinking: 'off' }), 'zh'))).toBe('关闭思考 · 总结飞书妙记会议内容');
    expect(lineText(show(titled({ thinking: 'off' }), 'en'))).toBe('Turn off thinking · 总结飞书妙记会议内容');
    expect(lineText(show(configureCall('{"thread_id":"t1","thinking":"off"', { status: 'running' }), 'zh'))).toBe('正在关闭思考 · t1');
    expect(lineText(show(titled({ thinking: 'high' }), 'en'))).toBe('Set effort to High · 总结飞书妙记会议内容');

    expect(lineText(show(titled({ role: 'reviewer' }), 'zh'))).toBe('改用 Review 模板 · 总结飞书妙记会议内容');
    expect(lineText(show(titled({ role: 'reviewer' }), 'en'))).toBe('Changed template to Review · 总结飞书妙记会议内容');

    const promptHost = show(titled({ role_prompt: '只关注安全漏洞和鉴权绕过' }), 'zh');
    expect(lineText(promptHost)).toBe('更新专长说明 · 总结飞书妙记会议内容');
    expect(lineText(promptHost)).not.toContain('鉴权绕过');
    const toolsHost = show(titled({ disallowed_tools: ['Bash', 'Write'] }), 'en');
    expect(lineText(toolsHost)).toBe('Updated tool permissions · 总结飞书妙记会议内容');
    expect(lineText(toolsHost)).not.toContain('Bash');
  });

  it('merges two changes in full and collapses three or more to the first plus count with the full list on hover', () => {
    const base = { thread_id: 't1', status: 'done', model: 'managed/kimi-k3.2' };
    const result = JSON.stringify({ thread_id: 't1', title: '总结飞书妙记会议内容', status: 'done' });
    const twoZh = show(configureCall(base, { resultText: result }), 'zh');
    expect(lineText(twoZh)).toBe('标为已完成、换用 Kimi K3.2 · 总结飞书妙记会议内容');
    expect(twoZh.querySelector('.tl-dim')!.getAttribute('data-hint')).toBe(lineText(twoZh));

    const four = { ...base, thinking: 'high', disallowed_tools: ['Bash'] };
    const fourZh = show(configureCall(four, { resultText: result }), 'zh');
    expect(lineText(fourZh)).toBe('标为已完成，另改 3 项 · 总结飞书妙记会议内容');
    expect(fourZh.querySelector('.tl-dim')!.getAttribute('data-hint')).toBe('标为已完成、换用 Kimi K3.2、思考强度调为 High、调整工具权限 · 总结飞书妙记会议内容');
    const fourEn = show(configureCall(four, { resultText: result }), 'en');
    expect(lineText(fourEn)).toBe('Set to Done, plus 3 more · 总结飞书妙记会议内容');
    expect(fourEn.querySelector('.tl-dim')!.getAttribute('data-hint')).toBe('Set to Done, switched model to Kimi K3.2, set effort to High, updated tool permissions · 总结飞书妙记会议内容');

    const threeZh = show(configureCall({ ...base, thinking: 'off' }, { resultText: result }), 'zh');
    expect(lineText(threeZh)).toBe('标为已完成，另改 2 项 · 总结飞书妙记会议内容');
    expect(threeZh.querySelector('.tl-dim')!.getAttribute('data-hint')).toBe('标为已完成、换用 Kimi K3.2、关闭思考 · 总结飞书妙记会议内容');
  });

  it('handles running partial arguments with neutral progress wording and no partial values', () => {
    expect(lineText(show(configureCall('', { status: 'running' }), 'zh'))).toBe('正在修改设置');
    expect(lineText(show(configureCall('', { status: 'running' }), 'en'))).toBe('Updating settings');
    expect(lineText(show(configureCall('{"thread_id":"t1","status":"do', { status: 'running' }), 'zh'))).toBe('正在修改设置 · t1');
    expect(lineText(show(configureCall('{"thread_id":"t1","status":"done","thinking":"hi', { status: 'running' }), 'zh'))).toBe('正在标为已完成 · t1');
    expect(lineText(show(configureCall('{"thread_id":"t1","status":"done"', { status: 'running' }), 'en'))).toBe('Setting to Done · t1');
  });

  it('renders failures as a project line with failed action wording, expandable reason and no raw args in the head', async () => {
    const threadId = fixture.threads[0]!.id;
    const threadTitle = fixture.threads[0]!.title;
    const reason = 'Cannot mark a working thread as done';
    const host = show(configureCall({ thread_id: threadId, status: 'done', disallowed_tools: ['Bash'] }, {
      status: 'error',
      output: [reason],
    }), 'zh');
    expect(lineText(host)).toContain(`修改失败：标为已完成、调整工具权限 · ${threadTitle}`);
    expect(lineText(host)).not.toContain('未能');
    expect(lineText(host)).not.toContain('disallowed_tools');
    expect(lineText(host)).not.toContain('Bash');
    expect(host.querySelector('.tool-line.err')).not.toBeNull();
    const toggle = host.querySelector<HTMLButtonElement>('button[aria-expanded]');
    expect(toggle).not.toBeNull();
    toggle!.click();
    await nextTick();
    expect(host.textContent).toContain(reason);

    const failedEn = show(configureCall({ thread_id: threadId, status: 'done' }, { status: 'error', resultText: reason }), 'en');
    expect(lineText(failedEn)).toContain(`Failed: Set to Done · ${threadTitle}`);

    const manyFailed = show(configureCall({ thread_id: threadId, status: 'done', thinking: 'off', role: 'reviewer' }, { status: 'error', output: [reason] }), 'zh');
    expect(lineText(manyFailed)).toBe(`修改失败：标为已完成，另改 2 项 · ${threadTitle}`);
    expect(manyFailed.querySelector('.tl-dim')!.getAttribute('data-hint')).toBe(`修改失败：标为已完成、关闭思考、改用 Review 模板 · ${threadTitle}`);
    const manyFailedEn = show(configureCall({ thread_id: threadId, status: 'done', thinking: 'off', role: 'reviewer' }, { status: 'error', output: [reason] }), 'en');
    expect(lineText(manyFailedEn)).toBe(`Failed: Set to Done, plus 2 more · ${threadTitle}`);
  });

  it('keeps long titles in a truncating span with the full text available as a hint', () => {
    const longTitle = '实现子会话列表三行布局与 PR 状态标签并补充完整的回归测试覆盖';
    const host = show(configureCall({ thread_id: 't1', status: 'done' }, { resultText: JSON.stringify({ thread_id: 't1', title: longTitle }) }), 'zh');
    const span = host.querySelector<HTMLElement>('.tl-dim')!;
    expect(span).not.toBeNull();
    expect(span.classList.contains('tl-name')).toBe(false);
    expect(span.dataset['hint']).toBe(`标为已完成 · ${longTitle}`);
  });
});
