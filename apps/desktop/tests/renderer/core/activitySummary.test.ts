import { beforeAll, describe, expect, it } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import type { Translator } from '../../../src/renderer/core/contracts';
import {
  summarizeActivity,
  summarizeLive,
  type ActivityClauseProvider,
  type ActivitySummaryItem,
  type SummaryClause,
} from '../../../src/renderer/core/lib/activitySummary';

const i18n = createKimiI18n({ locale: 'zh' });
const t: Translator = (key, params) => (params === undefined ? i18n.global.t(key) : i18n.global.t(key, params));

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

beforeAll(() => {
  i18n.global.locale.value = 'zh';
});

describe('summarizeActivity', () => {
  it('aggregates per kind and lists the kinds by importance', () => {
    const s = summarizeActivity(t, [tool('read'), tool('bash'), tool('read'), tool('grep'), tool('bash')]);
    expect(render(s.clauses)).toBe('运行了 2 条命令 · 读取了 2 个文件 · 搜索了 1 次');
    expect(s.hasError).toBe(false);
  });

  it('normalizes tool names and folds multi_edit into edit', () => {
    const s = summarizeActivity(t, [tool('Read'), tool('edit'), tool('MultiEdit'), tool('write'), tool('shell')]);
    expect(render(s.clauses)).toBe('编辑了 2 个文件 · 写入了 1 个文件 · 运行了 1 条命令 · 读取了 1 个文件');
  });

  it('attaches the failure clause to its own kind in the same tone', () => {
    const s = summarizeActivity(t, [tool('read'), tool('bash'), tool('bash', { status: 'error' })]);
    const bash = s.clauses[0];
    expect(bash?.fragments).toEqual([
      { text: '运行了 2 条命令', tone: 'normal' },
      { text: '（1 次失败）', tone: 'normal' },
    ]);
    expect(s.hasError).toBe(true);
  });

  it('never narrates thinking items — they fold in but carry no clause', () => {
    const s = summarizeActivity(t, [tool('read'), thinking, thinking]);
    expect(render(s.clauses)).toBe('读取了 1 个文件');
  });

  it('appends the duration faint when given', () => {
    const s = summarizeActivity(t, [tool('read')], { durationMs: 26_800 });
    expect(s.clauses.at(-1)?.fragments).toEqual([{ text: '26s', tone: 'faint' }]);
  });

  it('omits a sub-second duration', () => {
    const s = summarizeActivity(t, [tool('read')], { durationMs: 400 });
    expect(render(s.clauses)).toBe('读取了 1 个文件');
  });

  it('falls back to the generic counter for unknown kinds', () => {
    const s = summarizeActivity(t, [tool('frobnicate'), tool('frobnicate')]);
    expect(render(s.clauses)).toBe('调用了 2 个工具');
  });

  it('merges distinct untyped tools into one counter at the end', () => {
    const s = summarizeActivity(t, [
      tool('read'),
      tool('mcp__kimi-cu__list_windows'),
      tool('bash'),
      tool('mcp__other__a', { status: 'error' }),
      tool('frobnicate'),
    ]);
    expect(render(s.clauses)).toBe('运行了 1 条命令 · 读取了 1 个文件 · 调用了 3 个工具（1 次失败）');
  });

  it('joins everything into a flat plain string for the tooltip', () => {
    const s = summarizeActivity(t, 
      [tool('read'), tool('read'), tool('bash', { status: 'error' }), thinking],
      { durationMs: 1500 },
    );
    expect(s.plain).toBe('运行了 1 条命令（1 次失败），读取了 2 个文件，1s');
  });
});

describe('summarizeLive', () => {
  it('leads with the current action using the tool argument as subject', () => {
    const current = tool('read', { arg: '{"path":"src/ActivityRun.vue"}', status: 'running' });
    const s = summarizeLive(t, [tool('read'), tool('grep'), current], current);
    expect(render([s.current!])).toBe('正在读取 src/ActivityRun.vue');
    expect(render(s.done)).toBe('读取了 1 个文件(faint) · 搜索了 1 次(faint)');
  });

  it('uses the thinking streaming label when the current item is thinking', () => {
    const s = summarizeLive(t, [tool('bash')], thinking);
    expect(render([s.current!])).toBe('思考中…');
    expect(render(s.done)).toBe('运行了 1 条命令(faint)');
  });

  it('aggregates everything when nothing is currently running', () => {
    const s = summarizeLive(t, [tool('read'), tool('read')], null);
    expect(s.current).toBeNull();
    expect(render(s.done)).toBe('读取了 2 个文件(faint)');
  });

  it('excludes other in-flight tools from the done stats (parallel calls)', () => {
    const current = tool('bash', { arg: '{"command":"sleep 1"}', status: 'running' });
    const s = summarizeLive(t, 
      [tool('bash'), tool('read', { status: 'running' }), current],
      current,
    );
    expect(render(s.done)).toBe('运行了 1 条命令(faint)');
  });

  it('keeps failure clauses in the live done stats', () => {
    const current = tool('grep', { arg: '{"pattern":"foo"}', status: 'running' });
    const s = summarizeLive(t, [tool('bash', { status: 'error' }), current], current);
    expect(s.done[0]?.fragments).toEqual([
      { text: '运行了 1 条命令', tone: 'faint' },
      { text: '（1 次失败）', tone: 'faint' },
    ]);
  });

  it('composes the plain text from current + done', () => {
    const current = tool('bash', { arg: '{"command":"pnpm test"}', status: 'running' });
    const s = summarizeLive(t, [tool('read'), current], current);
    expect(s.plain).toBe('正在运行 pnpm，读取了 1 个文件');
  });

  it('shows the running program name and falls back to generic label when none', () => {
    const named = tool('bash', { arg: '{"command":"bash -lc \\"pnpm build\\""}', status: 'running' });
    expect(render([summarizeLive(t, [named], named).current!])).toBe('正在运行 pnpm');
    i18n.global.locale.value = 'en';
    try {
      expect(render([summarizeLive(t, [named], named).current!])).toBe('Running pnpm');
    } finally {
      i18n.global.locale.value = 'zh';
    }
    const empty = tool('bash', { arg: '{"command":""}', status: 'running' });
    expect(render([summarizeLive(t, [empty], empty).current!])).toBe('正在运行命令');
    i18n.global.locale.value = 'en';
    try {
      expect(render([summarizeLive(t, [empty], empty).current!])).toBe('Running a command');
    } finally {
      i18n.global.locale.value = 'zh';
    }
  });

  it('keeps the action label when the current tool has no usable subject', () => {
    const current = tool('read', { arg: '{}', status: 'running' });
    expect(render([summarizeLive(t, [], current).current!])).toBe('正在读取…');
    const unknown = tool('frobnicate', { status: 'running' });
    expect(render([summarizeLive(t, [], unknown).current!])).toBe('正在执行…');
  });

  it('uses a workspace-relative path as the live subject of an in-flight write', () => {
    const current = tool('write', { arg: '{"path":"docs/new.md"}', status: 'running' });
    const s = summarizeLive(t, [], current);
    expect(render([s.current!])).toBe('正在写入 docs/new.md');
  });

  it('shortens an absolute path to its filename and keeps the full path in the tooltip', () => {
    const current = tool('write', { arg: '{"path":"/Users/moonshot/project/docs/new.md"}', status: 'running' });
    const s = summarizeLive(t, [tool('read'), current], current);
    expect(render([s.current!])).toBe('正在写入 new.md');
    expect(s.plain).toBe('正在写入 /Users/moonshot/project/docs/new.md，读取了 1 个文件');
  });

  it('shows only the action while tool arguments are incomplete JSON', () => {
    const current = tool('write', { arg: '{"path":"/Users/moonshot/project/docs/new', status: 'running' });
    const s = summarizeLive(t, [], current);
    expect(render([s.current!])).toBe('正在写入…');
    expect(s.plain).toBe('正在写入…');
  });

  it.each([
    ['write', 'content', '正在写入'],
    ['edit', 'old_string', '正在编辑'],
  ])('uses the completed path of an in-flight %s before its content finishes', (name, field, action) => {
    const current = tool(name, { arg: `{"path":"/Users/moonshot/project/docs/new.md","${field}":"unfinished`, status: 'running' });
    const s = summarizeLive(t, [], current);
    expect(render([s.current!])).toBe(`${action} new.md`);
    expect(s.plain).toBe(`${action} /Users/moonshot/project/docs/new.md`);
  });

  it('uses the FetchURL host instead of raw JSON', () => {
    const current = tool('FetchURL', { arg: '{"url":"https://api.npmjs.org/downloads/point/last-week/partial-json"}', status: 'running' });
    expect(render([summarizeLive(t, [], current).current!])).toBe('正在抓取 api.npmjs.org/downloads');
  });

  it('keeps a readable subject that starts with a brace', () => {
    const current = tool('grep', { arg: '{"pattern":"{foo}"}', status: 'running' });
    expect(render([summarizeLive(t, [], current).current!])).toBe('正在搜索 {foo}');
  });

  it('drops the prefix in English', () => {
    i18n.global.locale.value = 'en';
    try {
      const current = tool('read', { arg: '{"path":"a.ts"}', status: 'running' });
      const s = summarizeLive(t, [tool('bash', { status: 'error' }), current], current);
      expect(render([s.current!])).toBe('Reading a.ts');
      expect(s.done[0]?.fragments).toEqual([
        { text: 'ran 1 command', tone: 'faint' },
        { text: ' (1 failed)', tone: 'faint' },
      ]);
      expect(s.plain).toBe('Reading a.ts, ran 1 command (1 failed)');
      expect(summarizeActivity(t, [tool('edit'), tool('bash'), tool('todo')]).plain).toBe('Edited 1 file, ran 1 command, and 1 more action');
      const pending = tool('write', { arg: '{"path":"docs/new', status: 'running' });
      expect(render([summarizeLive(t, [], pending).current!])).toBe('Writing…');
    } finally {
      i18n.global.locale.value = 'zh';
    }
  });

  it('pluralizes English clauses by count (runs of one are common now)', () => {
    i18n.global.locale.value = 'en';
    try {
      expect(render(summarizeActivity(t, [tool('read')]).clauses)).toBe('Read 1 file');
      expect(render(summarizeActivity(t, [tool('read'), tool('read')]).clauses)).toBe('Read 2 files');
      expect(render(summarizeActivity(t, [tool('edit'), tool('multi_edit')]).clauses)).toBe('Edited 2 files');
    } finally {
      i18n.global.locale.value = 'zh';
    }
  });
});

describe('clause providers', () => {
  const provider: ActivityClauseProvider = {
    kind: 'browser',
    done: (tools, live) => tools.length > 1
      ? [{ fragments: [{ text: `pages ${tools.length}`, tone: live ? 'faint' : 'normal' }] }, { fragments: [{ text: 'clicks', tone: 'normal' }] }]
      : undefined,
    doing: (current, finished) => current.arg === '{}' ? undefined : `doing ${current.arg} after ${finished.length}`,
    tail: (tools) => tools.some((item) => item.status === 'error') ? { fragments: [{ text: 'retried', tone: 'faint' }] } : undefined,
    detail: (tools) => `all ${tools.length}`,
  };
  const browser = (over: Partial<{ arg: string; status: 'ok' | 'running' | 'error' }> = {}) => tool('mcp__desktop_browser__run', over);

  it('lets a provider replace its kind with several clauses and keeps the other kinds', () => {
    const s = summarizeActivity(t, [browser(), tool('read'), browser({ status: 'error' })], { durationMs: 2000, providers: [provider] });
    expect(render(s.clauses)).toBe('pages 2 · clicks · retried(faint) · 读取了 1 个文件 · 2s(faint)');
    expect(s.hasError).toBe(true);
    expect(s.detail).toBe('all 2');
    expect(s.plain).toBe('pages 2，clicks，retried，读取了 1 个文件，2s');
  });

  it('falls back to the default clause when the provider declines', () => {
    const s = summarizeActivity(t, [browser({ status: 'error' })], { providers: [provider] });
    expect(render(s.clauses)).toBe('执行了 1 次浏览器操作（1 次失败） · retried(faint)');
    expect(summarizeActivity(t, [browser()]).detail).toBeUndefined();
  });

  it('lets a provider narrate the current call and the finished calls while live', () => {
    const current = browser({ arg: '{"operation":"click"}', status: 'running' });
    const s = summarizeLive(t, [browser(), browser(), tool('read'), current], current, [provider]);
    expect(render([s.current!])).toBe('doing {"operation":"click"} after 2');
    expect(render(s.done)).toBe('pages 2(faint) · clicks · 读取了 1 个文件(faint)');
    expect(s.detail).toBe('all 3');
    const bare = browser({ status: 'running' });
    expect(render([summarizeLive(t, [bare], bare, [provider]).current!])).toBe('正在操作浏览器');
  });
});


describe('benign exit 1 in group summaries', () => {
  it('excludes benign exit 1 from failure counts while keeping real failures', () => {
    const benign = { name: 'Bash', arg: '{"command":"git diff"}', status: 'error' as const, output: ['diff --git a/x b/x', 'Command failed with exit code: 1.'] };
    const ok = { name: 'Read', arg: '{"path":"a.ts"}', status: 'ok' as const };
    const s = summarizeActivity(t, [{ kind: 'tool', tool: benign }, { kind: 'tool', tool: ok }]);
    expect(s.hasError).toBe(false);
    expect(s.plain).toBe('运行了 1 条命令，读取了 1 个文件');

    const fatal = { name: 'Bash', arg: '{"command":"pnpm test"}', status: 'error' as const, output: ['Command failed with exit code: 1.'] };
    const s2 = summarizeActivity(t, [{ kind: 'tool', tool: fatal }]);
    expect(s2.hasError).toBe(true);
    expect(s2.plain).toBe('运行了 1 条命令（1 次失败）');
  });
});

describe('group headline', () => {
  const notification: ActivitySummaryItem = { kind: 'notification', items: [{}, {}] };

  it('puts the most important clauses first when there are at most three', () => {
    const s = summarizeActivity(t, [tool('read'), tool('bash'), tool('edit')]);
    expect(render(s.headline)).toBe('编辑了 1 个文件 · 运行了 1 条命令 · 读取了 1 个文件');
    expect(s.capped).toBe(false);
  });

  it('keeps the two most important clauses and ends with a count of every other call', () => {
    const s = summarizeActivity(t, [tool('todo'), tool('read'), tool('ls'), tool('bash'), tool('web_fetch'), tool('edit')]);
    expect(render(s.headline)).toBe('编辑了 1 个文件 · 运行了 1 条命令 · 调用了 4 个工具');
    expect(s.capped).toBe(true);
    expect(render(s.clauses)).toBe('编辑了 1 个文件 · 运行了 1 条命令 · 抓取了 1 个网页 · 读取了 1 个文件 · 列出了 1 个目录 · 调用了 1 个工具');
    expect(s.plain).toBe('编辑了 1 个文件，运行了 1 条命令，抓取了 1 个网页，读取了 1 个文件，列出了 1 个目录，调用了 1 个工具');
  });

  it('carries failures of the folded calls on the trailing count', () => {
    const s = summarizeActivity(t, [tool('read', { status: 'error' }), tool('ls'), tool('bash'), tool('edit')]);
    expect(render(s.headline)).toBe('编辑了 1 个文件 · 运行了 1 条命令 · 调用了 2 个工具（1 次失败）');
    expect(s.hasError).toBe(true);
  });

  it('counts content and file-name searches as one clause', () => {
    const s = summarizeActivity(t, [tool('grep'), tool('glob'), tool('grep')]);
    expect(render(s.clauses)).toBe('搜索了 3 次');
  });

  it('folds tools without a clause of their own into the trailing count', () => {
    const s = summarizeActivity(t, [tool('todo'), tool('bash'), tool('todo')]);
    expect(render(s.headline)).toBe('运行了 1 条命令 · 调用了 2 个工具');
    expect(render(s.clauses)).toBe('运行了 1 条命令 · 调用了 2 个工具');
    expect(render(summarizeActivity(t, [tool('todo'), tool('todo')]).headline)).toBe('调用了 2 个工具');
  });

  it('counts files once however many times they are read or edited', () => {
    const edit = (path: string) => tool('edit', { arg: JSON.stringify({ path }) });
    const read = (path: string) => tool('read', { arg: JSON.stringify({ path }) });
    const s = summarizeActivity(t, [read('/a.ts'), read('/a.ts'), edit('/a.ts'), edit('/a.ts'), edit('/b.ts')]);
    expect(render(s.headline)).toBe('编辑了 2 个文件 · 读取了 1 个文件');
  });

  it('pluralizes the trailing count in English', () => {
    i18n.global.locale.value = 'en';
    const one = summarizeActivity(t, [tool('bash'), tool('todo')]);
    const many = summarizeActivity(t, [tool('bash'), tool('todo'), tool('todo')]);
    i18n.global.locale.value = 'zh';
    expect([one.headline, many.headline].map((clauses) => clauses.map((clause) => clause.fragments[0]?.text).join(', '))).toEqual(['Ran 1 command, and 1 more action', 'Ran 1 command, and 2 more actions']);
  });

  it('counts background notifications last', () => {
    const s = summarizeActivity(t, [tool('bash'), notification, tool('read')]);
    expect(render(s.clauses)).toBe('运行了 1 条命令 · 读取了 1 个文件 · 收到 2 条后台通知');
  });

  it('leaves room for the current action while live', () => {
    const running = tool('bash', { status: 'running', arg: JSON.stringify({ command: 'pnpm test' }) });
    const live = summarizeLive(t, [tool('read'), tool('ls'), tool('edit'), running], running);
    expect(render(live.shown)).toBe('编辑了 1 个文件(faint) · 调用了 2 个工具(faint)');
    expect(live.capped).toBe(true);
    expect(render(live.done)).toBe('编辑了 1 个文件(faint) · 读取了 1 个文件(faint) · 列出了 1 个目录(faint)');
  });
});

