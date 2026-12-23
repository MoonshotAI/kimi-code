// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, nextTick, type App } from 'vue';
import { createKimiI18n } from '../../../src/renderer/i18n/index';
import { parseDiff } from '../../../src/renderer/core/client';
import type { DiffViewLine } from '../../../src/renderer/core/client/types';

import {
  buildHunks,
  buildSplitRows,
  buildUnifiedRows,
  computeLineWordMarks,
  filterHunkLines,
} from '../../../src/renderer/features/changes/diffModel';
import { buildLineSegments } from '../../../src/renderer/features/changes/diffSegments';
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
  it('splits git patches into hunks and marks hunks that match the staged patch', () => {
    const uncommitted = parseDiff([
      '@@ -10,3 +10,4 @@ function alpha()',
      ' ctx',
      '-old',
      '+staged',
      '+unstaged',
      '@@ -40,2 +41,2 @@ function beta()',
      '-x',
      '+y',
    ].join('\n'));
    const staged = parseDiff([
      '@@ -10,2 +10,3 @@ function alpha()',
      '-old',
      '+staged',
      '+unstaged',
    ].join('\n'));

    const hunks = buildHunks(uncommitted, staged);
    expect(hunks).toHaveLength(2);
    expect(hunks[0]).toMatchObject({ oldStart: 10, newStart: 10, header: 'function alpha()', staged: true });
    expect(hunks[1]).toMatchObject({ oldStart: 40, newStart: 41, header: 'function beta()' });
    expect(hunks[1]!.staged).toBeUndefined();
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

  it('filters whitespace-only edit pairs when requested', () => {
    const lines = parseDiff('@@ -1,2 +1,2 @@\n-  a();\n+    a();\n-real\n+changed\n');
    const filtered = filterHunkLines(lines, true);
    expect(filtered.map((l) => l.text)).toEqual(['real', 'changed']);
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
    expect(startComment).toHaveBeenCalledWith({ hunkId: hunk.id, line: 10, side: 'new' });
  });

  it('matches only the staged location when identical edits appear in multiple hunks', () => {
    const uncommitted = parseDiff('@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n@@ -100,2 +100,2 @@\n ctx\n-old\n+new\n');
    const staged = parseDiff('@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n');
    const hunks = buildHunks(uncommitted, staged);
    expect(hunks[0]!.staged).toBe(true);
    expect(hunks[1]!.staged).toBeUndefined();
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
      commentTarget: { hunkId: hunk.id, line: 10, side: 'new' },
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
      commentTarget: { hunkId: hunk.id, line: 10, side: 'new' },
      commentDraft: 'note',
      onStartComment: startComment,
    });
    await nextTick();
    const splitRows = splitHost.querySelectorAll('.cdl-srow');
    expect(splitRows[0]!.nextElementSibling?.classList.contains('ccb')).toBe(true);
    splitRows[0]!.querySelector<HTMLButtonElement>('.cdl-plus-left')!.click();
    expect(startComment).toHaveBeenCalledWith({ hunkId: hunk.id, line: 10, side: 'old' });
  });

  it('offers context expansion between git patch hunks and shows binary and timeout states', async () => {
    const expandContext = vi.fn();
    const loadDiff = vi.fn();
    const file: ChangeFileSummary = { path: 'src/a.ts', status: 'modified', stagedState: 'none', additions: 2, deletions: 2, generated: false };
    const el = mount(ChangesFileCard, {
      file,
      expanded: true,
      layout: 'unified',
      wrap: false,
      wordHighlight: true,
      hideWhitespace: false,
      diff: { lines: parseDiff('@@ -10,1 +10,1 @@\n-a\n+b\n@@ -50,1 +50,1 @@\n-c\n+d\n'), loading: false },
      onExpandContext: expandContext,
    });
    await nextTick();
    const expandButtons = el.querySelectorAll<HTMLButtonElement>('.cfc-exp');
    expect(expandButtons.length).toBe(2);
    expect(expandButtons[1]!.textContent).toContain('39');
    expandButtons[1]!.click();
    expect(expandContext).toHaveBeenCalledWith(39);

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
      showStagedBadges: true,
      onLoadDiff: loadDiff,
    });
    await nextTick();
    expect(loadDiff).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain('Partly staged');
    expect(el.textContent).toContain('+12');
    expect(el.querySelector('.cfc-dir')?.textContent).toBe('packages/app/');
    expect(el.querySelector('.cfc-link')).toBeNull();
  });
});
