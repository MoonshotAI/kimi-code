import { beforeAll, describe, expect, it } from 'vitest';
import type { Translator } from '../../src/renderer/core/contracts';
import { i18n } from '../../src/renderer/locale';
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
  it('summarizes browser and non-browser operations into one short count clause', () => {
    const s = summarizeActivity(t, [tool('mcp__desktop_browser__run'), tool('read'), tool('mcp__desktop_browser__run', { status: 'error' })]);
    expect(render(s.clauses)).toBe('执行了 3 次工具调用（1 失败）');
  });

  it('produces a single plain summary clause without per-kind breakdown or duration', () => {
    const s = summarizeActivity(
      t,
      [tool('read'), tool('read'), tool('bash', { status: 'error' }), thinking],
      { durationMs: 1500, locale: 'zh' },
    );
    expect(s.clauses).toHaveLength(1);
    expect(s.plain).toBe('执行了 3 次工具调用（1 失败）');
  });
});

describe('summarizeLive', () => {
  it('names the running browser operation instead of the browser in general', () => {
    const current = tool('mcp__desktop_browser__run', { arg: '{"protocol":"kimi.browser/1.0.0","operation":"tab.reload"}', status: 'running' });
    const s = summarizeLive(t, [tool('mcp__desktop_browser__run'), current], current);
    expect(render([s.current!])).toBe('正在刷新页面');
    expect(render(s.done)).toBe('已完成 1 / 2(faint)');
    expect(s.plain).toBe('正在刷新页面 · 已完成 1 / 2');
    const unknown = tool('mcp__desktop_browser__run', { status: 'running' });
    const s2 = summarizeLive(t, [unknown], unknown);
    expect(render([s2.current!])).toBe('正在操作浏览器');
    expect(render(s2.done)).toBe('已完成 0 / 1(faint)');
  });
});
