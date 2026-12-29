import { beforeAll, describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import type { Translator } from '../../../src/renderer/core/contracts';
import {
  summarizeActivity,
  summarizeLive,
} from '../../../src/renderer/features/lib/activitySummary';
import type { ActivitySummaryItem } from '../../../src/renderer/features/lib/activitySummary';

const i18n = createKimiI18n({ locale: 'zh' });
const t: Translator = (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params));

function tool(name: string, over: { arg?: string; status?: 'ok' | 'running' | 'error'; output?: string[] } = {}): ActivitySummaryItem {
  return { kind: 'tool', tool: { name, arg: over.arg ?? '{}', status: over.status ?? 'ok', output: over.output } };
}

beforeAll(() => {
  i18n.global.locale.value = 'zh';
});

describe('compact activity group summary', () => {
  it('summarizes mixed settled tools as one short total count clause', () => {
    const items = [tool('Read'), tool('Bash'), tool('Read'), tool('TodoList'), tool('Grep')];
    const s = summarizeActivity(t, items);
    expect(s.clauses).toHaveLength(1);
    expect(s.plain).toBe('执行了 5 次工具调用');
    expect(s.hasError).toBe(false);
  });

  it('counts real failures while excluding benign exit 1 soft failures and thinking items', () => {
    const items = [
      tool('Bash', { arg: '{"command":"git status"}', status: 'ok' }),
      tool('Bash', { arg: '{"command":"grep foo README.md"}', status: 'error', output: ['Process exited with code 1'] }),
      tool('Bash', { arg: '{"command":"ls /missing"}', status: 'error', output: ['No such file or directory', 'Command failed with exit code: 1.'] }),
      tool('Read', { status: 'ok' }),
      { kind: 'thinking' },
    ];
    const s = summarizeActivity(t, items);
    expect(s.plain).toBe('执行了 4 次工具调用（1 失败）');
    expect(s.hasError).toBe(true);
  });

  it('excludes recovered tool failures from the group failure count', () => {
    const failed = tool('Bash', { arg: '{"command":"false"}', status: 'error', output: ['exit 2'] });
    const ok = tool('Read', { status: 'ok' });
    const recovered = new Set<object>([failed.tool]);
    const s = summarizeActivity(t, [failed, ok], { browser: { recovered } });
    expect(s.plain).toBe('执行了 2 次工具调用');
    expect(s.hasError).toBe(false);
  });

  it('formats live summary as current action plus progress fraction without listing finished kinds', () => {
    const running = tool('Bash', { arg: '{"command":"pnpm test"}', status: 'running' });
    const items = [tool('Read'), tool('Grep'), tool('Bash'), tool('Glob'), running];
    const current = items.at(-1)!;
    const s = summarizeLive(t, items, current);
    expect(s.current?.fragments.map((f) => f.text).join('')).toBe('正在运行 pnpm');
    expect(s.done).toHaveLength(1);
    expect(s.done[0]!.fragments.map((f) => f.text).join('')).toBe('已完成 4 / 5');
    expect(s.plain).toBe('正在运行 pnpm · 已完成 4 / 5');
  });

  it('omits progress fraction when only thinking items exist so far', () => {
    const thinking: ActivitySummaryItem = { kind: 'thinking' };
    const s = summarizeLive(t, [thinking], thinking);
    expect(s.done).toHaveLength(0);
    expect(s.plain).toBe(s.current!.fragments.map((f) => f.text).join(''));
  });
});
