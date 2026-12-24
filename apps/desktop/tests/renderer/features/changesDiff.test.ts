// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { buildWholeFileDiffLines, parseDiff, type DiffLineRange } from '../../../src/renderer/core/client';
import type { DiffViewLine } from '../../../src/renderer/core/client/types';

import {
  buildHunks,
  buildSplitRows,
  buildUnifiedRows,
  computeLineWordMarks,
  filterHunkLines,
} from '../../../src/renderer/features/changes/diffModel';
import { buildLineSegments } from '../../../src/renderer/features/changes/diffSegments';
import { splitSelectionText } from '../../../src/renderer/features/changes/splitSelection';
import ChangesDiffLines from '../../../src/renderer/features/changes/ChangesDiffLines.vue';
import ChangesFileCard from '../../../src/renderer/features/changes/ChangesFileCard.vue';
import type { ChangeFileSummary } from '../../../src/renderer/client/composables';

let app: App | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  vi.unstubAllGlobals();
});

function mount(component: unknown, props: Record<string, unknown>): HTMLDivElement {
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(component as never, props);
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  return host;
}

describe('changes diffModel', () => {
  it('splits git patches into hunks and labels none of them without staging patches', () => {
    const hunks = buildHunks(parseDiff('@@ -10,2 +10,2 @@ function alpha()\n-old\n+new\n ctx\n@@ -40 +40 @@ function beta()\n-x\n+y\n'));
    expect(hunks).toMatchObject([
      { oldStart: 10, newStart: 10, header: 'function alpha()' },
      { oldStart: 40, newStart: 40, header: 'function beta()' },
    ]);
    expect(hunks.map((hunk) => hunk.staging)).toEqual([undefined, undefined]);
  });

  describe('hunk staging labels', () => {
    const REWRITE_1 = '@@ -1 +1 @@\n-line 1\n+staged\n';
    const cases: Array<{ name: string; uncommitted: string; staged: string; unstaged: string; expected: string[] }> = [
      {
        name: 'fully staged and fully unstaged hunks',
        uncommitted: '@@ -1,2 +1,2 @@\n-line 1\n+staged\n line 2\n@@ -29,2 +29,2 @@\n line 29\n-line 30\n+unstaged\n',
        staged: REWRITE_1,
        unstaged: '@@ -30 +30 @@\n-line 30\n+unstaged\n',
        expected: ['staged', 'unstaged'],
      },
      {
        name: 'a hunk that mixes staged and unstaged lines',
        uncommitted: '@@ -1,3 +1,3 @@\n-line 1\n+staged\n line 2\n-line 3\n+unstaged\n',
        staged: REWRITE_1,
        unstaged: '@@ -3 +3 @@\n-line 3\n+unstaged\n',
        expected: ['part'],
      },
      {
        name: 'a staged line edited again in the worktree',
        uncommitted: '@@ -1,2 +1,2 @@\n-line 1\n+edited again\n line 2\n',
        staged: REWRITE_1,
        unstaged: '@@ -1 +1 @@\n-staged\n+edited again\n',
        expected: ['part'],
      },
      {
        name: 'a partially staged new file',
        uncommitted: '@@ -0,0 +1,2 @@\n+staged\n+unstaged\n',
        staged: '@@ -0,0 +1 @@\n+staged\n',
        unstaged: '@@ -1,0 +2 @@\n+unstaged\n',
        expected: ['part'],
      },
      {
        name: 'a new file whose staged line was dropped again in the worktree',
        uncommitted: '@@ -0,0 +1 @@\n+staged\n',
        staged: '@@ -0,0 +1,2 @@\n+staged\n+dropped\n',
        unstaged: '@@ -2 +1,0 @@\n-dropped\n',
        expected: ['part'],
      },
      {
        name: 'a staged deletion recreated in the worktree',
        uncommitted: '@@ -1,2 +1,3 @@\n line 1\n line 2\n+recreated\n',
        staged: '@@ -1,2 +0,0 @@\n-line 1\n-line 2\n',
        unstaged: '@@ -0,0 +1,3 @@\n+line 1\n+line 2\n+recreated\n',
        expected: ['part'],
      },
      {
        name: 'a staged rename with unstaged content edits',
        uncommitted: 'similarity index 90%\nrename from a.txt\nrename to b.txt\n@@ -4 +4 @@\n-line 4\n+unstaged\n',
        staged: 'similarity index 100%\nrename from a.txt\nrename to b.txt\n',
        unstaged: '@@ -4 +4 @@\n-line 4\n+unstaged\n',
        expected: ['unstaged'],
      },
      {
        name: 'identical edits of which only the first is staged',
        uncommitted: '@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n@@ -100,2 +100,2 @@\n ctx\n-old\n+new\n',
        staged: '@@ -2 +2 @@\n-old\n+new\n',
        unstaged: '@@ -101 +101 @@\n-old\n+new\n',
        expected: ['staged', 'unstaged'],
      },
    ];
    it.each(cases)('labels $name', ({ uncommitted, staged, unstaged, expected }) => {
      const hunks = buildHunks(parseDiff(uncommitted), { staged: parseDiff(staged), unstaged: parseDiff(unstaged) });
      expect(hunks.map((hunk) => hunk.staging)).toEqual(expected);
    });
  });

  it('folds whole-file snapshot diffs into context hunks with expandable gaps', () => {
    const lines: DiffViewLine[] = [];
    for (let n = 1; n <= 30; n++) {
      lines.push(n === 20 ? { type: 'del', text: 'before', oldNo: n } : { type: 'context', text: `line ${n}`, oldNo: n, newNo: n });
      if (n === 20) lines.push({ type: 'add', text: 'after', newNo: 20 });
    }
    const hunks = buildHunks(lines);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]!.gapBefore?.count).toBe(16);
    expect(hunks[0]!.lines[0]).toMatchObject({ type: 'context', oldNo: 17 });
  });

  describe('revealed gaps', () => {
    const OLD = Array.from({ length: 60 }, (_, i) => (i === 24 ? 'function middle() {' : ` line ${i + 1}`));
    const NEW = OLD.with(9, 'ten').with(29, 'thirty').with(49, 'fifty');
    const wide = [
      { type: 'hunk', text: '@@ -1,60 +1,60 @@' } as const,
      ...buildWholeFileDiffLines(`${OLD.join('\n')}\n`, `${NEW.join('\n')}\n`)!,
    ];
    const view = (revealed: readonly DiffLineRange[]): unknown[] =>
      buildHunks(wide, undefined, revealed).map((hunk) => [hunk.gapBefore?.count ?? 0, (hunk.lead?.length ?? 0) + hunk.lines.length]);

    it('keeps every gap folded when more context is loaded than was asked for', () => {
      expect(view([])).toEqual([[6, 8], [13, 8], [13, 8]]);
      expect(buildHunks(wide).map((hunk) => hunk.gapBefore)).toMatchObject([
        { range: [1, 6], missing: 0 }, { range: [14, 26], missing: 0 }, { range: [34, 46], missing: 0 },
      ]);
      expect(buildHunks(wide)[1]!.header).toBe('function middle() {');
    });

    it('opens only the revealed gap, and only its own lines when gaps merge', () => {
      expect(view([[14, 26]])).toEqual([[6, 8], [0, 21], [13, 8]]);
      const merged = buildHunks(parseDiff('@@ -1,60 +1,60 @@\n' + OLD.map((line, i) => (i === 49 ? `-${line}\n+fifty` : ` ${line}`)).join('\n')), undefined, [[14, 26]]);
      expect(merged.map((hunk) => [hunk.gapBefore?.range, hunk.lines[0]!.oldNo])).toEqual([[[1, 13], 14], [[27, 46], 47]]);
    });

    it('keeps staging labels on each hunk while gaps are open', () => {
      const staging = { staged: parseDiff('@@ -10 +10 @@\n- line 10\n+ten\n'), unstaged: parseDiff('@@ -30 +30 @@\n- line 30\n+thirty\n@@ -50 +50 @@\n- line 50\n+fifty\n') };
      expect(buildHunks(wide, staging, [[14, 26]]).map((hunk) => hunk.staging)).toEqual(['staged', 'unstaged', 'unstaged']);
    });

    it('shows a single revealed line after the last change', () => {
      expect(buildHunks(wide, undefined, [[58, 58]]).at(-1)).toMatchObject({ gapBefore: { count: 4 }, lines: [{ oldNo: 58 }] });
    });
  });

  it('pairs deleted and added rows in unified and split layouts with word-level marks', () => {
    const hunk = buildHunks(parseDiff('@@ -1,2 +1,2 @@\n-const timeoutMs = 300;\n+const timeoutMs = 500;\n keep();\n'))[0]!;
    const unified = buildUnifiedRows(hunk, { wordHighlight: true, hideWhitespace: false });
    expect(unified.map((r) => r.kind)).toEqual(['del', 'add', 'context']);
    expect(unified[0]!.marks).toBeDefined();
    expect(unified[0]!.text.slice(...unified[0]!.marks![0]!)).toBe('300');
    expect(unified[1]!.text.slice(...unified[1]!.marks![0]!)).toBe('500');

    const split = buildSplitRows(hunk, { wordHighlight: true, hideWhitespace: false });
    expect(split).toHaveLength(2);
    expect(split[0]!.left?.kind).toBe('del');
    expect(split[0]!.right?.kind).toBe('add');
    expect(split[1]!.left).toBe(split[1]!.right);
  });

  it('marks word-level edits including full-line rewrites and multiple edited words', () => {
    expect(computeLineWordMarks('abc', 'xyz')).toEqual({ oldMarks: [[0, 3]], newMarks: [[0, 3]] });
    const marks = computeLineWordMarks('const a = 1, b = 2;', 'const a = 3, b = 4;');
    expect(marks?.oldMarks).toEqual([[10, 11], [17, 18]]);
    expect(marks?.newMarks).toEqual([[10, 11], [16, 17]]);
  });

  it('does not mark an unchanged word when only a trailing phrase is removed', () => {
    const oldText = 'Pick a scope at the top of the Changes panel to inspect diffs inline.';
    const newText = 'Pick a scope at the top of the Changes panel.';
    const marks = computeLineWordMarks(oldText, newText);
    expect(marks?.newMarks).toBeUndefined();
    expect(marks?.oldMarks?.map(([start, end]) => oldText.slice(start, end)).join('')).not.toContain('panel');
    expect(marks?.oldMarks?.map(([start, end]) => oldText.slice(start, end)).join('')).toContain('inspect diffs inline');
  });

  it('turns whitespace-only edits into context lines the way git diff -w does', () => {
    const lines = parseDiff('@@ -1,2 +1,2 @@\n-  a();\n+    a();\n-real\n+changed\n');
    expect(filterHunkLines(lines, true)).toEqual([
      { type: 'context', text: '    a();', oldNo: 1, newNo: 1 },
      { type: 'del', text: 'real', oldNo: 2 },
      { type: 'add', text: 'changed', newNo: 2 },
    ]);

    const wrapped = parseDiff('@@ -1,2 +1,4 @@\n-a();\n-b();\n+if (x) {\n+  a();\n+  b();\n+}\n');
    expect(filterHunkLines(wrapped, true).map((l) => [l.type, l.text, l.oldNo, l.newNo])).toEqual([
      ['add', 'if (x) {', undefined, 1],
      ['context', '  a();', 1, 2],
      ['context', '  b();', 2, 3],
      ['add', '}', undefined, 4],
    ]);
    const hunk = buildHunks(wrapped)[0]!;
    expect(buildSplitRows(hunk, { wordHighlight: true, hideWhitespace: true }).map((row) => [row.left?.kind ?? null, row.right?.kind ?? null])).toEqual([
      [null, 'add'],
      ['context', 'context'],
      ['context', 'context'],
      [null, 'add'],
    ]);
  });

  it('splits syntax tokens across word-mark boundaries', () => {
    const segments = buildLineSegments(
      'abcdef',
      [{ content: 'abc', color: 'red' }, { content: 'def', color: 'blue' }],
      [[2, 4]],
    );
    expect(segments).toEqual([
      { text: 'ab', color: 'red', marked: false },
      { text: 'c', color: 'red', marked: true },
      { text: 'd', color: 'blue', marked: true },
      { text: 'ef', color: 'blue', marked: false },
    ]);
  });
});

describe('ChangesDiffLines and ChangesFileCard', () => {
  it('renders unified rows and opens a line comment target from the + button', async () => {
    const startComment = vi.fn();
    const hunk = buildHunks(parseDiff('@@ -10,1 +10,1 @@\n-old\n+new\n'))[0]!;
    const el = mount(ChangesDiffLines, {
      hunk,
      fileName: 'a.ts',
      layout: 'unified',
      wrap: false,
      wordHighlight: true,
      hideWhitespace: false,
      tokensFor: () => null,
      onStartComment: startComment,
    });
    await nextTick();
    const rows = el.querySelectorAll('.cdl-row');
    expect(rows).toHaveLength(2);
    rows[1]!.querySelector<HTMLButtonElement>('.cdl-plus')!.click();
    expect(startComment).toHaveBeenCalledWith({ line: 10, side: 'new' });
  });

  it('leaves the colour of highlighted words to the stylesheet, which keeps it readable', async () => {
    const props = { hunk: buildHunks(parseDiff('@@ -10,1 +10,1 @@\n-commit aaaa\n+commit bbbb\n'))[0]!, fileName: 'sub', layout: 'unified', wrap: false, wordHighlight: true, hideWhitespace: false };
    const plain = mount(ChangesDiffLines, { ...props, tokensFor: () => null });
    const coloured = mount(ChangesDiffLines, { ...props, tokensFor: () => [{ content: 'commit bbbb', color: '#6A737D', offset: 0 }] });
    await nextTick();
    const marks = (el: HTMLElement): string[] => [...el.querySelectorAll<HTMLElement>('mark')].map((mark) => `${mark.style.color}|${mark.style.getPropertyValue('--cdl-token')}`);
    expect(new Set(marks(plain))).toEqual(new Set(['|']));
    expect(new Set(marks(coloured))).toEqual(new Set(['|#6A737D']));
  });

  it('keeps an open comment anchored to its line across layout switches and supports old-side split comments', async () => {
    const startComment = vi.fn();
    const hunk = buildHunks(parseDiff('@@ -10,2 +10,2 @@\n-old\n+new\n context line\n'))[0]!;
    const el = mount(ChangesDiffLines, {
      hunk,
      fileName: 'a.ts',
      layout: 'unified',
      wrap: false,
      wordHighlight: true,
      hideWhitespace: false,
      tokensFor: () => null,
      commentTarget: { line: 10, side: 'new' },
      commentDraft: 'note',
      onStartComment: startComment,
    });
    await nextTick();
    expect(el.querySelectorAll('.cdl-row')[1]!.nextElementSibling?.classList.contains('ccb')).toBe(true);

    const splitHost = mount(ChangesDiffLines, {
      hunk,
      fileName: 'a.ts',
      layout: 'split',
      wrap: false,
      wordHighlight: true,
      hideWhitespace: false,
      tokensFor: () => null,
      commentTarget: { line: 10, side: 'new' },
      commentDraft: 'note',
      onStartComment: startComment,
    });
    await nextTick();
    const splitRows = splitHost.querySelectorAll('.cdl-srow');
    expect(splitRows[0]!.nextElementSibling?.classList.contains('ccb')).toBe(true);
    splitRows[0]!.querySelector<HTMLButtonElement>('.cdl-plus-left')!.click();
    expect(startComment).toHaveBeenCalledWith({ line: 10, side: 'old' });
  });

  it('treats the left column of an unchanged line as the current line, not a deleted one', async () => {
    const startComment = vi.fn();
    const el = mount(ChangesDiffLines, {
      hunk: buildHunks(parseDiff('@@ -10,2 +12,2 @@\n-old\n+new\n context line\n'))[0]!,
      fileName: 'a.ts',
      layout: 'split',
      wrap: false,
      wordHighlight: true,
      hideWhitespace: false,
      tokensFor: () => null,
      commentTarget: { line: 10, side: 'old' },
      commentDraft: '',
      onStartComment: startComment,
    });
    await nextTick();
    expect(el.querySelector('.ccb-head')!.textContent).toBe('Comment on a.ts:10 (deleted line)');
    expect([...el.querySelectorAll('.cdl-plus-left')].map((plus) => plus.getAttribute('aria-label'))).toEqual(['Comment on deleted line 10', 'Comment on line 13']);
    el.querySelectorAll<HTMLButtonElement>('.cdl-plus-left')[1]!.click();
    expect(startComment).toHaveBeenCalledWith({ line: 13, side: 'new' });
  });

  it('offers context expansion between git patch hunks and shows binary and timeout states', async () => {
    const revealLines = vi.fn();
    const loadDiff = vi.fn();
    const patch = (line: number, signature: string): string =>
      `@@ -${line - 3},7 +${line - 3},7 @@ ${signature}\n c1\n c2\n c3\n-old\n+new\n c4\n c5\n c6\n`;
    const file: ChangeFileSummary = { path: 'src/a.ts', status: 'modified', stagedState: 'none', additions: 2, deletions: 2, generated: false };
    const el = mount(ChangesFileCard, {
      file,
      expanded: true,
      layout: 'unified',
      wrap: false,
      wordHighlight: true,
      hideWhitespace: false,
      diff: { lines: parseDiff(`${patch(10, 'first()')}${patch(50, 'second()')}`), loading: false },
      onRevealLines: revealLines,
    });
    await nextTick();
    const expandButtons = el.querySelectorAll<HTMLButtonElement>('.cfc-exp');
    expect(expandButtons.length).toBe(2);
    expect([...expandButtons].map((button) => button.textContent?.trim())).toEqual(['6 unchanged lines', '33 unchanged lines']);
    expandButtons[0]!.click();
    expect(revealLines).toHaveBeenLastCalledWith([1, 6], 9);
    expandButtons[1]!.click();
    expect(revealLines).toHaveBeenLastCalledWith([14, 46], 20);
    expect(el.textContent).not.toContain('@@');
    expect(el.textContent).not.toContain('second()');
    vi.useFakeTimers();
    for (const clientX of [5, 6]) expandButtons[1]!.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX, clientY: 5 }));
    await vi.advanceTimersByTimeAsync(400);
    vi.useRealTimers();
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toContain('second()');

    const binHost = mount(ChangesFileCard, {
      file: { path: 'dist/bun.lockb', status: 'modified', stagedState: 'none', additions: null, deletions: null, binary: true, generated: true },
      expanded: true,
      layout: 'unified',
      wrap: false,
      wordHighlight: true,
      hideWhitespace: false,
      onLoadDiff: loadDiff,
    });
    await nextTick();
    expect(loadDiff).toHaveBeenCalledTimes(1);
    expect(binHost.querySelector('.cfc-loading')).not.toBeNull();

    const timeoutHost = mount(ChangesFileCard, {
      file,
      expanded: true,
      layout: 'unified',
      wrap: false,
      wordHighlight: true,
      hideWhitespace: false,
      diff: { lines: [], loading: false, unavailable: 'timeout' },
    });
    await nextTick();
    expect(timeoutHost.textContent).toContain('Diff unavailable');
  });

  it('shows no hunk header when nothing is hidden above the change', async () => {
    const card = async (status: ChangeFileSummary['status'], patch: string): Promise<HTMLElement> => {
      app?.unmount();
      host?.remove();
      const el = mount(ChangesFileCard, {
        file: { path: 'src/a.ts', status, stagedState: 'none', additions: 1, deletions: 0, generated: false },
        expanded: true,
        layout: 'unified',
        wrap: false,
        wordHighlight: true,
        hideWhitespace: false,
        diff: { lines: parseDiff(patch), loading: false },
      });
      await nextTick();
      return el;
    };
    const added = await card('added', '@@ -0,0 +1 @@\n+new\n');
    expect(added.querySelector('.cfc-hh')).toBeNull();
    expect(added.textContent).not.toContain('New file');
    expect((await card('modified', '@@ -1,2 +1,3 @@\n+new\n a\n b\n')).querySelector('.cfc-hh')).toBeNull();
    expect((await card('modified', '@@ -5,2 +5,3 @@\n a\n+new\n b\n')).querySelector('.cfc-exp')?.textContent).toContain('4 unchanged lines');
  });

  it('loads expanded generated files directly without an extra reveal step', async () => {
    const file: ChangeFileSummary = {
      path: 'packages/app/pnpm-lock.yaml',
      status: 'modified',
      stagedState: 'part',
      additions: 12,
      deletions: 4,
      generated: true,
    };
    const loadDiff = vi.fn();
    const el = mount(ChangesFileCard, {
      file,
      expanded: true,
      layout: 'unified',
      wrap: false,
      wordHighlight: true,
      hideWhitespace: false,
      stagingScope: 'uncommitted',
      onLoadDiff: loadDiff,
    });
    await nextTick();
    expect(loadDiff).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('Partially staged');
    expect(el.textContent).toContain('+12');
    expect(el.querySelector('.cfc-dir')?.textContent).toBe('packages/app/');
    expect(el.querySelector('.cfc-link')).toBeNull();
  });

  it('badges partially staged files in every working-tree scope and labels every hunk only in Uncommitted', async () => {
    const file: ChangeFileSummary = { path: 'src/a.ts', status: 'modified', stagedState: 'part', additions: 2, deletions: 2, generated: false };
    const diff = {
      lines: parseDiff('@@ -1,3 +1,3 @@\n-a\n+A\n b\n-c\n+C\n@@ -20 +20 @@\n-d\n+D\n@@ -40 +40 @@\n-e\n+E\n'),
      loading: false,
      stagingPatches: {
        staged: parseDiff('@@ -1 +1 @@\n-a\n+A\n@@ -20 +20 @@\n-d\n+D\n'),
        unstaged: parseDiff('@@ -3 +3 @@\n-c\n+C\n@@ -40 +40 @@\n-e\n+E\n'),
      },
    };
    const mountIn = async (stagingScope: 'uncommitted' | 'staged' | 'unstaged' | null, overrides: Partial<ChangeFileSummary> = {}) => {
      app?.unmount();
      host?.remove();
      const el = mount(ChangesFileCard, { file: { ...file, ...overrides }, expanded: true, layout: 'unified', wrap: false, wordHighlight: true, hideWhitespace: false, stagingScope, diff });
      await nextTick();
      return {
        badge: el.querySelector('.cfc-staging')?.textContent?.trim(),
        hunks: [...el.querySelectorAll('.cfc-hstaging')].map((label) => label.textContent?.trim()),
      };
    };
    expect(await mountIn('uncommitted')).toEqual({ badge: 'Partially staged', hunks: ['Partially staged', 'Staged', 'Unstaged'] });
    expect(await mountIn('staged')).toEqual({ badge: 'Partially staged', hunks: [] });
    expect(await mountIn('unstaged')).toEqual({ badge: 'Partially staged', hunks: [] });
    expect(await mountIn(null)).toEqual({ badge: undefined, hunks: [] });
    expect(await mountIn('staged', { stagedState: 'all' })).toMatchObject({ badge: undefined });
    expect(await mountIn('uncommitted', { status: 'conflicted' })).toMatchObject({ badge: undefined });
  });
});

describe('side-by-side selection', () => {
  it('copies one side only, without rows the side does not have', () => {
    const el = mount(ChangesDiffLines, {
      hunk: buildHunks(parseDiff('@@ -1,4 +1,5 @@\n one\n-two\n+TWO\n+extra\n \n four\n'))[0]!,
      fileName: 'a.txt',
      layout: 'split',
      wrap: false,
      wordHighlight: true,
      hideWhitespace: false,
      tokensFor: () => null,
    });
    const selection = window.getSelection()!;
    const cells = (side: string): Element[] => [...el.querySelectorAll(`.cdl-srow > ${side}`)];
    const rows = [...el.querySelectorAll('.cdl-srow')];
    selection.setBaseAndExtent(rows[0]!, 0, rows.at(-1)!, rows.at(-1)!.childNodes.length);
    expect(splitSelectionText(el, selection, 'new')).toBe('one\nTWO\nextra\n\nfour');
    expect(splitSelectionText(el, selection, 'old')).toBe('one\ntwo\n\nfour');

    const right = cells('.cdl-code:not(.cdl-left)');
    const text = (cell: Element): Node => {
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()!.textContent === '');
      return walker.currentNode;
    };
    selection.setBaseAndExtent(text(right[2]!), 3, text(right[0]!), 1);
    expect(splitSelectionText(el, selection, 'new')).toBe('ne\nTWO\next');
    selection.removeAllRanges();
    expect(splitSelectionText(el, selection, 'new')).toBeNull();
  });
});
