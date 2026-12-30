// @vitest-environment jsdom
import { createApp, h, nextTick } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => ({ Markdown: { props: ['text'], template: '<p>{{ text }}</p>' } }));

import type { AppProjectThread, AppThreadCompaction } from '../../../src/renderer/core/api';
import type { ToolCall } from '../../../src/renderer/core/client/types';
import { sessionsStore } from '../../../src/renderer/client/stores';
import { atlasProjectFixture } from '../../../src/renderer/client/testing';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { isProjectLineTool } from '../../../src/renderer/features/chat/projectTools';
import ProjectThreadTool from '../../../src/renderer/features/chat/tool-calls/ProjectThreadTool.vue';
import { projectActions } from '../../../src/renderer/client/composables/projectActions';

const fixture = atlasProjectFixture();
let unmount = (): void => {};

afterEach(() => {
  unmount();
  projectActions().resetProjects();
  sessionsStore().activeSessionId = undefined;
});

function show(tool: ToolCall, compactions: AppThreadCompaction[], locale: 'en' | 'zh') {
  const threads: AppProjectThread[] = fixture.threads.map((thread) => (thread.id === 'tests' ? { ...thread, title: 'Tests', compactions } : thread));
  projectActions().setSessionThreads(fixture.sessionId, threads);
  sessionsStore().activeSessionId = fixture.sessionId;
  const host = document.createElement('div');
  const app = createApp({ render: () => h(ProjectThreadTool, { tool }) });
  app.use(createKimiI18n({ locale }));
  app.mount(host);
  unmount = () => app.unmount();
  return host;
}

const started: ToolCall = {
  id: 'call-1',
  name: 'ThreadCompact',
  arg: JSON.stringify({ thread_id: 'tests', keep: 'the names' }),
  status: 'ok',
  output: [JSON.stringify({ thread_id: 'tests', title: 'Tests', compaction_id: 'c1', note: 'Compaction started' })],
} as ToolCall;
const at = '2026-12-24T00:00:00.000Z';

it.each([
  ['en', 'running', 'Compacting Tests'],
  ['en', 'done', 'Compacted Tests'],
  ['en', 'failed', 'Could not compact Tests'],
  ['zh', 'running', '正在压缩 Tests 的上下文'],
  ['zh', 'done', '已压缩 Tests 的上下文'],
  ['zh', 'failed', '未能压缩 Tests 的上下文'],
] as const)('says in one line how a compaction ended (%s, %s)', (locale, state, line) => {
  expect(show(started, [{ id: 'c1', state, at }, { id: 'c2', state: 'done', at }], locale).textContent).toBe(line);
});

it('counts a compaction the thread no longer lists as finished', () => {
  expect(show(started, [], 'en').textContent).toBe('Compacted Tests');
});

it('tells the reason of a failure, also when the thread refused', async () => {
  const failed = show(started, [{ id: 'c1', state: 'failed', reason: 'The provider is down', at }], 'en');
  failed.querySelector<HTMLElement>('button[aria-expanded]')!.click();
  await nextTick();
  expect(failed.textContent).toContain('The provider is down');
  unmount();
  const refused = { ...started, status: 'error', output: ['"Tests" was not compacted: it is working.'] } as ToolCall;
  expect(isProjectLineTool(refused, {})).toBe(true);
  expect(isProjectLineTool({ ...refused, name: 'ThreadStop' }, {})).toBe(false);
  const host = show(refused, [], 'en');
  expect(host.textContent).toBe('Could not compact Tests');
  host.querySelector<HTMLElement>('button[aria-expanded]')!.click();
  await nextTick();
  expect(host.textContent).toContain('it is working');
});
