import { beforeAll, describe, expect, it } from 'vitest';
import type { Translator } from '@moonshot-ai/app-core/contracts';
import { i18n } from '../../src/renderer/i18n/instance';
import {
  summarizeActivity,
  summarizeLive,
  type ActivitySummaryItem,
  type SummaryClause,
} from '../../src/renderer/features/support';

function tool(name: string, over: Partial<{ arg: string; status: 'ok' | 'running' | 'error' }> = {}): ActivitySummaryItem {
  return { kind: 'tool', tool: { name, arg: over.arg ?? '{}', status: over.status ?? 'ok' } };
}

const thinking: ActivitySummaryItem = { kind: 'thinking' };

function render(clauses: SummaryClause[]): string {
  return clauses
    .map((c) =>
      c.fragments.map((f) => (f.tone === 'normal' ? f.text : `${f.text}(${f.tone})`)).join(''),
    )
    .join(' · ');
}

const t: Translator = (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params));

beforeAll(() => {
  i18n.global.locale.value = 'zh';
});

describe('summarizeActivity', () => {
  it('counts browser operations as their own kind', () => {
    const s = summarizeActivity(t, [tool('mcp__desktop_browser__run'), tool('read'), tool('mcp__desktop_browser__run', { status: 'error' })]);
    expect(render(s.clauses)).toBe('执行了 2 次浏览器操作（1 失败） · 读取了 1 个文件');
  });

  it('joins everything into a flat plain string for the tooltip', () => {
    const s = summarizeActivity(
      t,
      [tool('read'), tool('read'), tool('bash', { status: 'error' }), thinking],
      { durationMs: 1500, locale: 'zh' },
    );
    expect(s.plain).toBe('读取了 2 个文件 · 运行了 1 条命令（1 失败） · 1 秒');
  });
});

describe('summarizeLive', () => {
  it('names the running browser operation instead of the browser in general', () => {
    const current = tool('mcp__desktop_browser__run', { arg: '{"protocol":"kimi.browser/1.0.0","operation":"tab.reload"}', status: 'running' });
    const s = summarizeLive(t, [tool('mcp__desktop_browser__run'), current], current);
    expect(render([s.current!])).toBe('正在刷新页面');
    expect(render(s.done)).toBe('已执行了 1 次浏览器操作(faint)');
    const unknown = tool('mcp__desktop_browser__run', { status: 'running' });
    expect(render([summarizeLive(t, [unknown], unknown).current!])).toBe('正在操作浏览器');
  });
});
