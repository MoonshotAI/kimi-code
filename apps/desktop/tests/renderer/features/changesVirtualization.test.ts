// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, KeepAlive, nextTick, ref, type App } from 'vue';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import type { GitStatusEntry, KimiWebApi } from '../../../src/renderer/core/api';
import { PANEL_QUOTE_CONTAINER, selectionQuoteAnchor } from '../../../src/renderer/client/lib/quoteSelection';
import { initClientApi, resetClientApi } from '../../../src/renderer/client/client/api';
import { createFakeKimiWebApi } from '../../../src/renderer/client/testing/fakeKimiWebApi';
import { changesStore, changesViewKey } from '../../../src/renderer/client/stores/changes';
import { clientPinia } from '../../../src/renderer/client/stores/pinia';
vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { template: '<div />' },
}));

import ChangesPanel from '../../../src/renderer/features/changes/ChangesPanel.vue';
import FilePreview from '../../../src/renderer/features/FilePreview.vue';
import HighlightedCode from '../../../src/renderer/features/HighlightedCode.vue';
import InspectorHttpDetail from '../../../src/renderer/features/panel/InspectorHttpDetail.vue';
import {
  resetShikiHighlighter,
} from '../../../src/renderer/features/lib/shikiHighlighter';
import type { HighlightWorkerRequest, HighlightWorkerResponse } from '../../../src/renderer/features/lib/shikiTokens';
import { nextMillisecond } from './helpers/dom';

class ImmediateHighlightWorker {
  static requests: Array<Extract<HighlightWorkerRequest, { type: 'highlight' }>> = [];
  static cancels: number[] = [];
  onmessage: ((event: MessageEvent<HighlightWorkerResponse>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessageerror: ((event: Event) => void) | null = null;

  postMessage(msg: HighlightWorkerRequest): void {
    if (msg.type === 'cancel') {
      ImmediateHighlightWorker.cancels.push(msg.id);
      return;
    }
    ImmediateHighlightWorker.requests.push(msg);
    const color = msg.theme === 'github-dark' ? '#ff7b72' : '#cf222e';
    queueMicrotask(() => {
      for (const block of msg.blocks) {
        const tokens = block.lines.map((line) => [{ content: line, color }]);
        this.onmessage?.({
          data: { type: 'chunk', id: msg.id, key: block.key, startLine: 0, tokens },
        } as MessageEvent<HighlightWorkerResponse>);
      }
      this.onmessage?.({ data: { type: 'done', id: msg.id } } as MessageEvent<HighlightWorkerResponse>);
    });
  }

  terminate(): void {}
}

let app: App | undefined;
let host: HTMLDivElement | undefined;

function makeUnifiedPatch(lineCount: number, tag: string): string {
  const out = [`@@ -1,${lineCount} +1,${lineCount} @@`];
  for (let i = 1; i <= lineCount; i++) {
    if (i % 10 === 0) {
      out.push(`-const old_${tag}_${i} = ${i};`);
      out.push(`+const new_${tag}_${i} = ${i + 1};`);
    } else {
      out.push(` const ctx_${tag}_${i} = ${i};`);
    }
  }
  return `${out.join('\n')}\n`;
}

async function flush(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
    await nextTick();
  }
  await nextMillisecond();
}

beforeEach(() => {
  resetShikiHighlighter();
  ImmediateHighlightWorker.requests = [];
  ImmediateHighlightWorker.cancels = [];
  vi.stubGlobal('Worker', ImmediateHighlightWorker);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal('ResizeObserver', class { observe(): void {} unobserve(): void {} disconnect(): void {} });
  document.documentElement.dataset['colorScheme'] = 'light';
  document.documentElement.dataset['fontScale'] = 'medium';
  changesStore().$reset();
  changesStore().updatePrefs({ layout: 'unified', wrap: false, showTree: true, testsLast: false, groupByFolder: false });
});

afterEach(async () => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  resetClientApi();
  resetShikiHighlighter();
  document.documentElement.dataset['colorScheme'] = 'light';
  document.documentElement.dataset['fontScale'] = 'medium';
  document.documentElement.style.removeProperty('--user-font-mono');
  document.documentElement.style.removeProperty('--user-code-size');
  document.documentElement.style.removeProperty('--duration-base');
  await Promise.resolve();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ChangesPanel virtualization and lazy worker highlighting', () => {
  function setupMultiFileRepo(fileCount: number, linesPerFile: number) {
    const files = Array.from({ length: fileCount }, (_, idx) => {
      const path = `src/mod-${String(idx + 1).padStart(2, '0')}.ts`;
      return {
        path,
        indexStatus: 'modified' as const,
        worktreeStatus: 'modified' as const,
        uncommittedStats: { additions: Math.floor(linesPerFile / 10), deletions: Math.floor(linesPerFile / 10) },
      };
    });
    const status: GitStatusEntry = {
      branch: 'main',
      ahead: 0,
      behind: 0,
      entries: Object.fromEntries(files.map((f) => [f.path, 'modified'])),
      additions: files.length * Math.floor(linesPerFile / 10),
      deletions: files.length * Math.floor(linesPerFile / 10),
      head: 'abc1234',
      files,
      commits: [],
      refs: [],
      defaultBranch: 'main',
    };
    const api = createFakeKimiWebApi({
      getGitStatus: vi.fn().mockResolvedValue(status),
      getFileDiff: vi.fn().mockImplementation(async (_sid: string, path: string) => ({
        path,
        diff: makeUnifiedPatch(linesPerFile, path.replace(/\W+/g, '_')),
        truncated: false,
      })),
      readFile: vi.fn().mockResolvedValue({ size: 100 }),
    } as unknown as KimiWebApi);
    initClientApi(api);
    return files;
  }

  function installVirtualGeometry(clientHeight: number, cardHeight: number): () => void {
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('cp-list') ? clientHeight : 0;
      },
    });
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const list = this.classList.contains('cp-list') ? this : this.closest<HTMLElement>('.cp-list');
      if (this.classList.contains('cp-list')) {
        return { top: 0, bottom: clientHeight, left: 0, right: 900, width: 900, height: clientHeight, x: 0, y: 0, toJSON: () => {} };
      }
      if (list && this.classList.contains('cfc')) {
        const cards = [...list.querySelectorAll<HTMLElement>('.cfc[data-path]')];
        const idx = cards.indexOf(this);
        if (idx >= 0) {
          const top = 12 + idx * (cardHeight + 12) - list.scrollTop;
          return { top, bottom: top + cardHeight, left: 0, right: 900, width: 900, height: cardHeight, x: 0, y: top, toJSON: () => {} };
        }
      }
      if (list && this.classList.contains('cfc-body')) {
        const card = this.closest<HTMLElement>('.cfc[data-path]');
        const cards = [...list.querySelectorAll<HTMLElement>('.cfc[data-path]')];
        const idx = card ? cards.indexOf(card) : -1;
        if (idx >= 0) {
          const top = 12 + idx * (cardHeight + 12) + 40 - list.scrollTop;
          return { top, bottom: top + cardHeight - 40, left: 0, right: 900, width: 900, height: cardHeight - 40, x: 0, y: top, toJSON: () => {} };
        }
      }
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => {} };
    });
    return () => {
      rectSpy.mockRestore();
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
    };
  }

  it('virtualizes large multi-file diffs, defers offscreen highlighting, and re-highlights on theme change', async () => {
    setupMultiFileRepo(8, 220);
    const restoreGeometry = installVirtualGeometry(600, 4800);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(12);

      const cards = host.querySelectorAll<HTMLElement>('.cfc[data-path]');
      expect(cards).toHaveLength(8);

      const mountedRows = host.querySelectorAll('.cdl-row');
      expect(mountedRows.length).toBeGreaterThan(20);
      expect(mountedRows.length).toBeLessThan(150);

      expect(cards[0]!.querySelectorAll('.cdl-row').length).toBeGreaterThan(20);
      expect(cards[5]!.querySelectorAll('.cdl-row')).toHaveLength(0);
      expect(cards[5]!.querySelector('.cfc-vspace')).not.toBeNull();

      const firstColored = cards[0]!.querySelector<HTMLElement>('.cdl-code span[style*="color"]');
      expect(firstColored).not.toBeNull();
      expect(firstColored!.style.color).toBe('rgb(207, 34, 46)');

      const requestsBeforeScroll = ImmediateHighlightWorker.requests.length;
      expect(requestsBeforeScroll).toBeLessThan(4);

      const firstBeforeSmallScroll = cards[0]!.querySelector<HTMLElement>('.cdl-row')?.dataset.line;
      const lastBeforeSmallScroll = [...cards[0]!.querySelectorAll<HTMLElement>('.cdl-row')].at(-1)?.dataset.line;
      list.scrollTop = 120;
      list.dispatchEvent(new Event('scroll'));
      await flush(6);
      expect(cards[0]!.querySelector<HTMLElement>('.cdl-row')?.dataset.line).toBe(firstBeforeSmallScroll);
      expect([...cards[0]!.querySelectorAll<HTMLElement>('.cdl-row')].at(-1)?.dataset.line).toBe(lastBeforeSmallScroll);

      list.scrollTop = 5 * 4812;
      list.dispatchEvent(new Event('scroll'));
      await flush(12);
      expect(cards[5]!.querySelectorAll('.cdl-row').length).toBeGreaterThan(20);
      expect(cards[0]!.querySelectorAll('.cdl-row')).toHaveLength(0);
      expect(ImmediateHighlightWorker.requests.length).toBeGreaterThan(requestsBeforeScroll);

      document.documentElement.dataset['colorScheme'] = 'dark';
      await flush(12);
      const darkColored = cards[5]!.querySelector<HTMLElement>('.cdl-code span[style*="color"]');
      expect(darkColored).not.toBeNull();
      expect(darkColored!.style.color).toBe('rgb(255, 123, 114)');
    } finally {
      restoreGeometry();
    }
  });

  it('supports keyboard range commenting on a virtualized file where not all lines are mounted', async () => {
    setupMultiFileRepo(2, 220);
    const attached = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();
    const restoreGeometry = installVirtualGeometry(500, 4800);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, {
        sessionId: 's1',
        cwd: '/repo',
        root: '/repo',
        roots: ['/repo'],
        onAttachComment: attached,
      });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(12);

      const card0 = host.querySelectorAll<HTMLElement>('.cfc[data-path]')[0]!;
      const mountedCount = card0.querySelectorAll('.cdl-row').length;
      expect(mountedCount).toBeLessThan(200);

      const firstPlus = card0.querySelector<HTMLButtonElement>('.cdl-plus')!;
      firstPlus.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }));
      await flush(4);
      firstPlus.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }));
      await flush(4);
      expect(card0.querySelectorAll('[data-marking]').length).toBe(3);

      firstPlus.click();
      await flush(6);
      const box = card0.querySelector<HTMLTextAreaElement>('.ccb textarea')!;
      expect(box).not.toBeNull();
      box.value = 'Check these three lines';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      await flush(4);
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await flush(4);
      expect(attached).toHaveBeenCalledTimes(1);
      expect(attached.mock.calls[0]![0]).toMatchObject({
        path: 'src/mod-01.ts',
        comment: 'Check these three lines',
      });
    } finally {
      restoreGeometry();
    }
  });

  it('keeps small single-file diffs unvirtualized with all rows rendered and colored', async () => {
    setupMultiFileRepo(1, 30);
    const restoreGeometry = installVirtualGeometry(600, 600);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      expect(host.querySelectorAll('.cdl-row')).toHaveLength(21);
      expect(host.querySelector('.cfc-vspace')).toBeNull();
      expect(host.querySelector('.cdl-code span[style*="color"]')).not.toBeNull();
    } finally {
      restoreGeometry();
    }
  });

  it('keeps ChangesPanel virtualized when collapsed to clientHeight === 0 instead of mounting all rows', async () => {
    setupMultiFileRepo(8, 220);
    let currentHeight = 600;
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('cp-list') ? currentHeight : 0;
      },
    });
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const list = this.classList.contains('cp-list') ? this : this.closest<HTMLElement>('.cp-list');
      if (this.classList.contains('cp-list')) {
        return { top: 0, bottom: currentHeight, left: 0, right: 900, width: 900, height: currentHeight, x: 0, y: 0, toJSON: () => {} };
      }
      if (list && this.classList.contains('cfc')) {
        const idx = [...list.querySelectorAll<HTMLElement>('.cfc[data-path]')].indexOf(this);
        if (idx >= 0) {
          const top = 12 + idx * 4812 - list.scrollTop;
          return { top, bottom: top + 4800, left: 0, right: 900, width: 900, height: 4800, x: 0, y: top, toJSON: () => {} };
        }
      }
      if (list && this.classList.contains('cfc-body')) {
        const card = this.closest<HTMLElement>('.cfc[data-path]');
        const idx = card ? [...list.querySelectorAll<HTMLElement>('.cfc[data-path]')].indexOf(card) : -1;
        if (idx >= 0) {
          const top = 12 + idx * 4812 + 40 - list.scrollTop;
          return { top, bottom: top + 4760, left: 0, right: 900, width: 900, height: 4760, x: 0, y: top, toJSON: () => {} };
        }
      }
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => {} };
    });

    const resizeCallbacks: Array<(entries: ResizeObserverEntry[]) => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: (entries: ResizeObserverEntry[]) => void) { resizeCallbacks.push(cb); }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });

    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(8);
      const beforeHide = host.querySelectorAll('.cdl-row').length;
      expect(beforeHide).toBeGreaterThan(20);
      expect(beforeHide).toBeLessThan(150);

      currentHeight = 0;
      for (const cb of resizeCallbacks) {
        cb([{ contentRect: { height: 0, width: 900 } } as ResizeObserverEntry]);
      }
      list.dispatchEvent(new Event('scroll'));
      await flush(8);
      expect(host.querySelectorAll('.cdl-row').length).toBeLessThan(150);
    } finally {
      rectSpy.mockRestore();
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
    }
  });

  it('reconstructs split-diff selection across unmounted rows without ChangesPanel onListCopy overwriting it and excludes .is-empty placeholders', async () => {
    const lineCount = 800;
    const beforeLines = Array.from({ length: lineCount }, (_, i) => `const old_line_${i + 1} = ${i + 1};`);
    const afterLines = Array.from({ length: lineCount - 2 }, (_, i) =>
      i === 6 ? '' : `const new_line_${i + 1} = ${i + 1};`,
    );
    const diff = [
      'diff --git a/src/split-large.ts b/src/split-large.ts',
      '--- a/src/split-large.ts',
      '+++ b/src/split-large.ts',
      `@@ -1,${lineCount} +1,${afterLines.length} @@`,
      ...beforeLines.slice(0, 6).map((l) => `-${l}`),
      ...afterLines.slice(0, 6).map((l) => `+${l}`),
      `-const del_only_a = 1;`,
      `-const del_only_b = 2;`,
      ` `,
      ...beforeLines.slice(9).map((l) => `-${l}`),
      ...afterLines.slice(7).map((l) => `+${l}`),
    ].join('\n');
    const status: GitStatusEntry = {
      branch: 'main',
      ahead: 0,
      behind: 0,
      entries: { 'src/split-large.ts': 'modified' },
      additions: afterLines.length,
      deletions: lineCount,
      head: 'abc1234',
      files: [{
        path: 'src/split-large.ts',
        indexStatus: 'modified',
        worktreeStatus: 'modified',
        uncommittedStats: { additions: afterLines.length, deletions: lineCount },
      }],
      commits: [],
      refs: [],
      defaultBranch: 'main',
    };
    const api = createFakeKimiWebApi({
      getGitStatus: vi.fn().mockResolvedValue(status),
      getFileDiff: vi.fn().mockResolvedValue({ path: 'src/split-large.ts', diff, truncated: false }),
      readFile: vi.fn().mockResolvedValue({ size: 100 }),
    } as unknown as KimiWebApi);
    initClientApi(api);
    changesStore().updatePrefs({ layout: 'split' });

    const restoreGeometry = installVirtualGeometry(500, lineCount * 20 + 60);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);
      list.dataset.selectSide = 'new';

      const startCode = host.querySelector<HTMLElement>('.cdl-srow[data-row-index="5"] .cdl-code:not(.cdl-left)')!;
      const nextCode = host.querySelector<HTMLElement>('.cdl-srow[data-row-index="8"] .cdl-code:not(.cdl-left)')!;
      expect(startCode).not.toBeNull();
      expect(host.querySelector('.cdl-srow[data-row-index="6"] .cdl-code:not(.cdl-left).is-empty')).not.toBeNull();
      expect(host.querySelector('.cdl-srow[data-row-index="7"] .cdl-code:not(.cdl-left).is-empty')).not.toBeNull();
      const sel = window.getSelection()!;
      const initRange = document.createRange();
      initRange.setStart(startCode, 0);
      initRange.setEnd(nextCode, nextCode.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(initRange);
      document.dispatchEvent(new Event('selectionchange'));
      await flush(6);

      list.scrollTop = 12_000;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);

      const pinnedStart = host.querySelector<HTMLElement>('.cdl-srow[data-row-index="5"] .cdl-code:not(.cdl-left)');
      const endCode = host.querySelector<HTMLElement>('.cdl-srow[data-row-index="600"] .cdl-code:not(.cdl-left)');
      expect(pinnedStart).not.toBeNull();
      expect(endCode).not.toBeNull();

      const wideRange = document.createRange();
      wideRange.setStart(pinnedStart!, 0);
      wideRange.setEnd(endCode!, endCode!.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(wideRange);
      document.dispatchEvent(new Event('selectionchange'));
      await flush(6);

      const writes: string[] = [];
      const copyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(copyEvent, 'clipboardData', {
        value: { setData: (_mime: string, value: string) => writes.push(value) },
      });
      pinnedStart!.dispatchEvent(copyEvent);

      expect(copyEvent.defaultPrevented).toBe(true);
      expect(writes).toHaveLength(1);
      const expected = [afterLines[5]!, '', ...afterLines.slice(7, 599)];
      expect(writes[0]!).toBe(expected.join('\n'));
      sel.removeAllRanges();
    } finally {
      restoreGeometry();
    }
  });

  it('reconstructs selections spanning multiple hunks when middle hunks are unmounted by virtualization', async () => {
    const hunkCount = 40;
    const patchLines: string[] = [
      'diff --git a/src/multi-hunk.ts b/src/multi-hunk.ts',
      '--- a/src/multi-hunk.ts',
      '+++ b/src/multi-hunk.ts',
    ];
    for (let hIdx = 0; hIdx < hunkCount; hIdx++) {
      const startLine = hIdx * 100 + 1;
      patchLines.push(`@@ -${startLine},6 +${startLine},6 @@`);
      patchLines.push(` ctx_${hIdx}_a`);
      patchLines.push(`-old_${hIdx}_b`);
      patchLines.push(`+new_${hIdx}_b`);
      patchLines.push(` ctx_${hIdx}_c`);
      patchLines.push(` ctx_${hIdx}_d`);
      patchLines.push(` ctx_${hIdx}_e`);
      patchLines.push(` ctx_${hIdx}_f`);
    }
    const status: GitStatusEntry = {
      branch: 'main',
      ahead: 0,
      behind: 0,
      entries: { 'src/multi-hunk.ts': 'modified' },
      additions: hunkCount,
      deletions: hunkCount,
      head: 'abc1234',
      files: [{
        path: 'src/multi-hunk.ts',
        indexStatus: 'modified',
        worktreeStatus: 'modified',
        uncommittedStats: { additions: hunkCount, deletions: hunkCount },
      }],
      commits: [],
      refs: [],
      defaultBranch: 'main',
    };
    const api = createFakeKimiWebApi({
      getGitStatus: vi.fn().mockResolvedValue(status),
      getFileDiff: vi.fn().mockResolvedValue({ path: 'src/multi-hunk.ts', diff: patchLines.join('\n'), truncated: false }),
      readFile: vi.fn().mockResolvedValue({ size: 100 }),
    } as unknown as KimiWebApi);
    initClientApi(api);
    changesStore().updatePrefs({ layout: 'unified' });

    const restoreGeometry = installVirtualGeometry(400, hunkCount * 170 + 60);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);

      const hunk0 = host.querySelector<HTMLElement>('.cfc-hunk[data-hunk-id]')!;
      const hunk0Id = hunk0.dataset.hunkId!;
      const startCode = hunk0.querySelector<HTMLElement>('.cdl-row[data-row-index="1"] .cdl-code')!;
      const nextCode = hunk0.querySelector<HTMLElement>('.cdl-row[data-row-index="2"] .cdl-code')!;
      const sel = window.getSelection()!;
      const initRange = document.createRange();
      initRange.setStart(startCode, 0);
      initRange.setEnd(nextCode, nextCode.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(initRange);
      document.dispatchEvent(new Event('selectionchange'));
      await flush(6);

      list.scrollTop = 5500;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);

      const mountedHunks = [...host.querySelectorAll<HTMLElement>('.cfc-hunk[data-hunk-id]')];
      expect(mountedHunks.length).toBeLessThan(hunkCount);
      const pinnedHunk0 = mountedHunks.find((el) => el.dataset.hunkId === hunk0Id)!;
      const farHunk = mountedHunks.at(-1)!;
      expect(pinnedHunk0).toBeDefined();
      expect(farHunk.dataset.hunkId).not.toBe(hunk0Id);

      const pinnedStart = pinnedHunk0.querySelector<HTMLElement>('.cdl-row[data-row-index="1"] .cdl-code')!;
      const farEnd = farHunk.querySelector<HTMLElement>('.cdl-row[data-row-index="2"] .cdl-code')!;
      const wideRange = document.createRange();
      wideRange.setStart(pinnedStart, 0);
      wideRange.setEnd(farEnd, farEnd.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(wideRange);
      document.dispatchEvent(new Event('selectionchange'));
      await flush(6);

      const writes: string[] = [];
      const copyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(copyEvent, 'clipboardData', {
        value: { setData: (_mime: string, value: string) => writes.push(value) },
      });
      pinnedStart.dispatchEvent(copyEvent);

      expect(copyEvent.defaultPrevented).toBe(true);
      expect(writes).toHaveLength(1);
      const lines = writes[0]!.split('\n');
      expect(lines[0]).toBe(pinnedStart.textContent);
      expect(lines.at(-1)).toBe(farEnd.textContent);
      expect(writes[0]!).toContain('old_0_b');
      expect(writes[0]!).toContain('new_15_b');
      expect(writes[0]!).toContain('new_20_b');
      sel.removeAllRanges();
    } finally {
      restoreGeometry();
    }
  });

  it('reconstructs selections spanning multiple file cards when middle cards are unmounted', async () => {
    setupMultiFileRepo(6, 220);
    const restoreGeometry = installVirtualGeometry(500, 4800);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(12);

      const cards = [...host.querySelectorAll<HTMLElement>('.cfc[data-path]')];
      expect(cards).toHaveLength(6);
      const startCode = cards[0]!.querySelector<HTMLElement>('.cdl-row[data-row-index="0"] .cdl-code')!;
      const nextCode = cards[0]!.querySelector<HTMLElement>('.cdl-row[data-row-index="1"] .cdl-code')!;
      const sel = window.getSelection()!;
      const initRange = document.createRange();
      initRange.setStart(startCode, 0);
      initRange.setEnd(nextCode, nextCode.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(initRange);
      document.dispatchEvent(new Event('selectionchange'));
      await flush(6);

      list.scrollTop = 5 * 4812;
      list.dispatchEvent(new Event('scroll'));
      await flush(12);

      expect(cards[2]!.querySelectorAll('.cdl-row')).toHaveLength(0);
      expect(cards[3]!.querySelectorAll('.cdl-row')).toHaveLength(0);
      const pinnedStart = cards[0]!.querySelector<HTMLElement>('.cdl-row[data-row-index="0"] .cdl-code');
      const endCode = cards[5]!.querySelector<HTMLElement>('.cdl-row[data-row-index="1"] .cdl-code');
      expect(pinnedStart).not.toBeNull();
      expect(endCode).not.toBeNull();

      const wideRange = document.createRange();
      wideRange.setStart(pinnedStart!, 0);
      wideRange.setEnd(endCode!, endCode!.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(wideRange);
      document.dispatchEvent(new Event('selectionchange'));
      await flush(6);

      const writes: string[] = [];
      const copyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(copyEvent, 'clipboardData', {
        value: { setData: (_mime: string, value: string) => writes.push(value) },
      });
      pinnedStart!.dispatchEvent(copyEvent);

      expect(copyEvent.defaultPrevented).toBe(true);
      expect(writes).toHaveLength(1);
      const lines = writes[0]!.split('\n');
      expect(lines[0]).toBe(pinnedStart!.textContent);
      expect(lines.at(-1)).toBe(endCode!.textContent);
      expect(writes[0]!).toContain('src_mod_01_ts');
      expect(writes[0]!).toContain('src_mod_03_ts');
      expect(writes[0]!).toContain('src_mod_04_ts');
      expect(writes[0]!).toContain('src_mod_06_ts');
      sel.removeAllRanges();
    } finally {
      restoreGeometry();
    }
  });

  it('reconstructs panel-level select-all on [data-panel-content] for both single-file and multi-file virtualized diffs', async () => {
    setupMultiFileRepo(1, 400);
    const restoreGeometry = installVirtualGeometry(400, 8400);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(12);

      expect(host.querySelectorAll('.cdl-row').length).toBeLessThan(200);
      const panelContent = host.querySelector<HTMLElement>('[data-panel-content]')!;
      const sel = window.getSelection()!;
      sel.selectAllChildren(panelContent);

      const writes: string[] = [];
      const copyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(copyEvent, 'clipboardData', {
        value: { setData: (_mime: string, value: string) => writes.push(value) },
      });
      panelContent.dispatchEvent(copyEvent);

      expect(copyEvent.defaultPrevented).toBe(true);
      expect(writes).toHaveLength(1);
      expect(writes[0]!).toContain('ctx_src_mod_01_ts_7');
      expect(writes[0]!).toContain('new_src_mod_01_ts_200');
      expect(writes[0]!).toContain('new_src_mod_01_ts_400');

      changesStore().updatePrefs({ layout: 'split' });
      await flush(10);
      delete list.dataset.selectSide;
      sel.selectAllChildren(panelContent);
      const splitWrites: string[] = [];
      const splitCopyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(splitCopyEvent, 'clipboardData', {
        value: { setData: (_mime: string, value: string) => splitWrites.push(value) },
      });
      panelContent.dispatchEvent(splitCopyEvent);
      expect(splitCopyEvent.defaultPrevented).toBe(true);
      expect(splitWrites).toHaveLength(1);
      expect(splitWrites[0]!).toContain('old_src_mod_01_ts_200');
      expect(splitWrites[0]!).toContain('new_src_mod_01_ts_200');
      expect(splitWrites[0]!).toContain('old_src_mod_01_ts_400');
      expect(splitWrites[0]!).toContain('new_src_mod_01_ts_400');

      changesStore().updatePrefs({ layout: 'unified' });
      await flush(10);
      const hunks = [...host.querySelectorAll<HTMLElement>('.cfc-hunk[data-hunk-id]')];
      expect(hunks.length).toBeGreaterThanOrEqual(2);
      const hunk0Start = hunks[0]!.querySelector<HTMLElement>('.cdl-row[data-row-index="0"] .cdl-code')!;
      const hunk1Header = hunks[1]!.querySelector<HTMLElement>('.cfc-hh')!;
      expect(hunk1Header).not.toBeNull();
      const hdrRange = document.createRange();
      hdrRange.setStart(hunk0Start, 0);
      hdrRange.setEnd(hunk1Header, hunk1Header.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(hdrRange);
      const hdrWrites: string[] = [];
      const hdrCopyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(hdrCopyEvent, 'clipboardData', {
        value: { setData: (_mime: string, value: string) => hdrWrites.push(value) },
      });
      hunk0Start.dispatchEvent(hdrCopyEvent);
      expect(hdrCopyEvent.defaultPrevented).toBe(true);
      expect(hdrWrites).toHaveLength(1);
      expect(hdrWrites[0]!).toContain('new_src_mod_01_ts_10');
      expect(hdrWrites[0]!).not.toContain('new_src_mod_01_ts_20');
      sel.removeAllRanges();
    } finally {
      restoreGeometry();
    }
  });

  it('keeps expanded card rendered during WAAPI bodySlide at t=0 and re-measures cards after expand/collapse finishes', async () => {
    setupMultiFileRepo(3, 220);
    document.documentElement.style.setProperty('--duration-base', '150ms');
    const runningAnims = new Map<Element, { phase: 'enter' | 'leave'; finish: () => void; cancel: () => void }>();
    const origAnimate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, keyframes: Keyframe[] | PropertyIndexedKeyframes | null) {
      const firstFrame = Array.isArray(keyframes) ? (keyframes[0] as Keyframe | undefined) : undefined;
      const phase: 'enter' | 'leave' = firstFrame?.height === '0px' ? 'enter' : 'leave';
      const listeners = new Map<string, Set<EventListener>>();
      const emit = (type: string) => {
        for (const fn of listeners.get(type) ?? []) fn(new Event(type));
      };
      const anim = {
        effect: { getComputedTiming: () => ({ progress: 0 }) },
        addEventListener: (type: string, fn: EventListener) => {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        cancel: () => {
          runningAnims.delete(this);
          emit('cancel');
        },
      } as unknown as Animation;
      runningAnims.set(this, {
        phase,
        finish: () => {
          runningAnims.delete(this);
          emit('finish');
        },
        cancel: () => anim.cancel(),
      });
      return anim;
    };

    let simulateZeroScrollHeight = false;
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('cp-list') ? 600 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.classList.contains('cfc-body')) return simulateZeroScrollHeight ? 0 : 4760;
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('cfc-body') ? 4760 : 40;
      },
    });
    const bodyHeightOf = (el: HTMLElement | null): number => {
      if (!el) return 0;
      return runningAnims.get(el)?.phase === 'enter' ? 0 : 4760;
    };
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const list = this.classList.contains('cp-list') ? this : this.closest<HTMLElement>('.cp-list');
      if (this.classList.contains('cp-list')) {
        return { top: 0, bottom: 600, left: 0, right: 900, width: 900, height: 600, x: 0, y: 0, toJSON: () => {} };
      }
      if (list && (this.classList.contains('cfc') || this.classList.contains('cfc-body'))) {
        const cards = [...list.querySelectorAll<HTMLElement>('.cfc[data-path]')];
        const card = this.classList.contains('cfc') ? this : this.closest<HTMLElement>('.cfc[data-path]')!;
        const idx = cards.indexOf(card);
        let top = 12 - list.scrollTop;
        for (let i = 0; i < idx; i++) {
          const prevBodyH = bodyHeightOf(cards[i]!.querySelector<HTMLElement>('.cfc-body'));
          top += 40 + prevBodyH + 12;
        }
        const bodyH = bodyHeightOf(card.querySelector<HTMLElement>('.cfc-body'));
        if (this.classList.contains('cfc')) {
          return { top, bottom: top + 40 + bodyH, left: 0, right: 900, width: 900, height: 40 + bodyH, x: 0, y: top, toJSON: () => {} };
        }
        return { top: top + 40, bottom: top + 40 + bodyH, left: 0, right: 900, width: 900, height: bodyH, x: 0, y: top + 40, toJSON: () => {} };
      }
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => {} };
    });

    try {
      const viewKey = changesViewKey('s1', '/repo');
      changesStore().setFileCollapsed(viewKey, 'src/mod-02.ts', true);
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);

      const cards = [...host.querySelectorAll<HTMLElement>('.cfc[data-path]')];
      expect(cards[0]!.querySelectorAll('.cdl-row').length).toBeGreaterThan(20);
      expect(cards[2]!.querySelectorAll('.cdl-row')).toHaveLength(0);

      cards[0]!.querySelector<HTMLButtonElement>('.cfc-tw')!.click();
      await flush(8);
      const card0Body = cards[0]!.querySelector<HTMLElement>('.cfc-body')!;
      expect(runningAnims.get(card0Body)?.phase).toBe('leave');
      expect(cards[2]!.querySelectorAll('.cdl-row')).toHaveLength(0);
      runningAnims.get(card0Body)!.finish();
      await flush(10);
      expect(cards[2]!.querySelectorAll('.cdl-row').length).toBeGreaterThan(20);

      cards[1]!.querySelector<HTMLButtonElement>('.cfc-tw')!.click();
      await flush(10);
      const card1Body = cards[1]!.querySelector<HTMLElement>('.cfc-body')!;
      expect(runningAnims.get(card1Body)?.phase).toBe('enter');
      expect(card1Body.getBoundingClientRect().height).toBe(0);
      expect(cards[1]!.querySelectorAll('.cdl-row').length).toBeGreaterThan(20);
      runningAnims.get(card1Body)!.finish();
      await flush(10);
      expect(cards[1]!.querySelectorAll('.cdl-row').length).toBeGreaterThan(20);

      cards[1]!.querySelector<HTMLButtonElement>('.cfc-tw')!.click();
      await flush(6);
      const collapsingBody = cards[1]!.querySelector<HTMLElement>('.cfc-body')!;
      expect(runningAnims.get(collapsingBody)?.phase).toBe('leave');
      runningAnims.get(collapsingBody)!.finish();
      await flush(8);

      simulateZeroScrollHeight = true;
      cards[1]!.querySelector<HTMLButtonElement>('.cfc-tw')!.click();
      await flush(8);
      const zeroBody = cards[1]!.querySelector<HTMLElement>('.cfc-body')!;
      expect(runningAnims.get(zeroBody)?.phase).toBe('enter');
      runningAnims.get(zeroBody)!.finish();
      await flush(10);
      expect(cards[1]!.querySelectorAll('.cdl-row').length).toBeGreaterThan(20);
    } finally {
      Element.prototype.animate = origAnimate;
      rectSpy.mockRestore();
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
      if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
      if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffsetHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, 'offsetHeight');
    }
  });

  it('does not stack-overflow when scrollTop > 0 and DOM card rects are unmeasured (height 0)', async () => {
    setupMultiFileRepo(2, 220);
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('cp-list') ? 600 : 0;
      },
    });
    let listRectHeight = 0;
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('cp-list')) {
        return { top: 0, bottom: listRectHeight, left: 0, right: 900, width: 900, height: listRectHeight, x: 0, y: 0, toJSON: () => {} };
      }
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => {} };
    });

    try {
      changesStore().setScrollTop(changesViewKey('s1', '/repo'), 500);
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.scrollTop = 500;
      expect(() => list.dispatchEvent(new Event('scroll'))).not.toThrow();

      listRectHeight = 600;
      expect(() => list.dispatchEvent(new Event('scroll'))).not.toThrow();
      changesStore().updatePrefs({ layout: 'split' });
      await flush(8);
      changesStore().updatePrefs({ layout: 'unified' });
      await flush(8);

      expect(host.querySelectorAll('.cdl-row').length).toBeGreaterThan(20);
    } finally {
      rectSpy.mockRestore();
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
    }
  });

  it('does not inject unselected mounted rows or phantom empty lines at gutter, zero-length, or opposite split-side boundaries', async () => {
    const lineCount = 800;
    const beforeLines = Array.from({ length: lineCount }, (_, i) => `const old_${i + 1} = ${i + 1};`);
    const afterLines = Array.from({ length: lineCount }, (_, i) => `const new_${i + 1} = ${i + 1};`);
    const diff = [
      'diff --git a/src/boundary.ts b/src/boundary.ts',
      '--- a/src/boundary.ts',
      '+++ b/src/boundary.ts',
      `@@ -1,${lineCount} +1,${lineCount} @@`,
      ...beforeLines.map((l) => `-${l}`),
      ...afterLines.map((l) => `+${l}`),
    ].join('\n');
    const status: GitStatusEntry = {
      branch: 'main',
      ahead: 0,
      behind: 0,
      entries: { 'src/boundary.ts': 'modified' },
      additions: lineCount,
      deletions: lineCount,
      head: 'abc1234',
      files: [{
        path: 'src/boundary.ts',
        indexStatus: 'modified',
        worktreeStatus: 'modified',
        uncommittedStats: { additions: lineCount, deletions: lineCount },
      }],
      commits: [],
      refs: [],
      defaultBranch: 'main',
    };
    initClientApi(createFakeKimiWebApi({
      getGitStatus: vi.fn().mockResolvedValue(status),
      getFileDiff: vi.fn().mockResolvedValue({ path: 'src/boundary.ts', diff, truncated: false }),
      readFile: vi.fn().mockResolvedValue({ size: 100 }),
    } as unknown as KimiWebApi));

    const restoreGeometry = installVirtualGeometry(500, lineCount * 40 + 60);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);

      const startCode = host.querySelector<HTMLElement>('.cdl-row[data-row-index="5"] .cdl-code')!;
      const sel = window.getSelection()!;
      const pinRange = document.createRange();
      pinRange.setStart(startCode, 0);
      pinRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(pinRange);
      document.dispatchEvent(new Event('selectionchange'));
      await flush(6);

      list.scrollTop = 12_000;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);

      const pinned5 = host.querySelector<HTMLElement>('.cdl-row[data-row-index="5"] .cdl-code')!;
      const row600Gutter = host.querySelector<HTMLElement>('.cdl-row[data-row-index="600"] .cdl-gut')!;
      const row600Code = host.querySelector<HTMLElement>('.cdl-row[data-row-index="600"] .cdl-code')!;
      expect(pinned5).not.toBeNull();
      expect(row600Gutter).not.toBeNull();

      const gutterRange = document.createRange();
      gutterRange.setStart(pinned5, 0);
      gutterRange.setEnd(row600Gutter, row600Gutter.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(gutterRange);

      const gutterWrites: string[] = [];
      const gutterCopy = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(gutterCopy, 'clipboardData', {
        value: { setData: (_m: string, v: string) => gutterWrites.push(v) },
      });
      pinned5.dispatchEvent(gutterCopy);
      expect(gutterCopy.defaultPrevented).toBe(true);
      expect(gutterWrites[0]!).toContain('const old_6 = 6;');
      expect(gutterWrites[0]!).toContain('const old_600 = 600;');
      expect(gutterWrites[0]!).not.toContain('const old_601 = 601;');

      const editableInRows = document.createElement('textarea');
      editableInRows.value = 'comment draft';
      host.querySelector('.cdl-rows')!.append(editableInRows);
      const editableWrites: string[] = [];
      const editableCopy = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(editableCopy, 'clipboardData', {
        value: { setData: (_m: string, v: string) => editableWrites.push(v) },
      });
      editableInRows.dispatchEvent(editableCopy);
      expect(editableCopy.defaultPrevented).toBe(false);
      expect(editableWrites).toEqual([]);
      editableInRows.remove();

      const zeroBoundaryRange = document.createRange();
      zeroBoundaryRange.setStart(pinned5, pinned5.childNodes.length);
      zeroBoundaryRange.setEnd(row600Code, 0);
      sel.removeAllRanges();
      sel.addRange(zeroBoundaryRange);

      const zeroWrites: string[] = [];
      const zeroCopy = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(zeroCopy, 'clipboardData', {
        value: { setData: (_m: string, v: string) => zeroWrites.push(v) },
      });
      pinned5.dispatchEvent(zeroCopy);
      expect(zeroCopy.defaultPrevented).toBe(true);
      const zeroLines = zeroWrites[0]!.split('\n');
      expect(zeroLines[0]).toBe('const old_7 = 7;');
      expect(zeroLines.at(-1)).toBe('const old_600 = 600;');

      changesStore().updatePrefs({ layout: 'split' });
      await flush(10);
      list.scrollTop = 0;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);
      list.dataset.selectSide = 'new';

      const splitStart = host.querySelector<HTMLElement>('.cdl-srow[data-row-index="5"] .cdl-code:not(.cdl-left)')!;
      const splitPin = document.createRange();
      splitPin.setStart(splitStart, 0);
      splitPin.collapse(true);
      sel.removeAllRanges();
      sel.addRange(splitPin);
      document.dispatchEvent(new Event('selectionchange'));
      await flush(6);

      list.scrollTop = 12_000;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);

      const pinnedSplit5 = host.querySelector<HTMLElement>('.cdl-srow[data-row-index="5"] .cdl-code:not(.cdl-left)')!;
      const row600Left = host.querySelector<HTMLElement>('.cdl-srow[data-row-index="600"] .cdl-code.cdl-left')!;
      const oppSideRange = document.createRange();
      oppSideRange.setStart(pinnedSplit5, 0);
      oppSideRange.setEnd(row600Left, row600Left.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(oppSideRange);

      const splitWrites: string[] = [];
      const splitCopy = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(splitCopy, 'clipboardData', {
        value: { setData: (_m: string, v: string) => splitWrites.push(v) },
      });
      pinnedSplit5.dispatchEvent(splitCopy);
      expect(splitCopy.defaultPrevented).toBe(true);
      expect(splitWrites[0]!).toContain('const new_6 = 6;');
      expect(splitWrites[0]!).toContain('const new_600 = 600;');
      expect(splitWrites[0]!).not.toContain('const new_601 = 601;');
      sel.removeAllRanges();
    } finally {
      restoreGeometry();
    }
  });

  it('does not copy entire file diffs when selecting .cfc-stale or .cfc-placeholder notices in single-card or cross-card ranges', async () => {
    const files = setupMultiFileRepo(2, 220);
    const restoreGeometry = installVirtualGeometry(5000, 4800);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const store = changesStore();
      const vk = changesViewKey('s1', '/repo');
      const k0 = store.diffCacheKey(vk, 'uncommitted', files[0]!.path);
      const k1 = store.diffCacheKey(vk, 'uncommitted', files[1]!.path);
      store.diffOf(k0)!.error = 'stale refresh error';
      store.diffOf(k0)!.truncated = true;
      store.diffOf(k1)!.error = 'card 1 stale error';
      await flush(10);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);

      const cards = [...host.querySelectorAll<HTMLElement>('.cfc[data-path]')];
      const card0Stale = cards[0]!.querySelector<HTMLElement>('.cfc-stale span')!;
      const card0Trunc = cards[0]!.querySelector<HTMLElement>('.cfc-placeholder')!;
      const card0Row0 = cards[0]!.querySelector<HTMLElement>('.cdl-row[data-row-index="0"] .cdl-code')!;
      const card1Stale = cards[1]!.querySelector<HTMLElement>('.cfc-stale span')!;
      const card1Row1 = cards[1]!.querySelector<HTMLElement>('.cdl-row[data-row-index="1"] .cdl-code')!;
      expect(card0Stale).not.toBeNull();
      expect(card0Trunc).not.toBeNull();
      expect(card1Stale).not.toBeNull();

      const sel = window.getSelection()!;
      const runCopy = (target: Element): { prevented: boolean; plain: string | null } => {
        let plain: string | null = null;
        const ev = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
        Object.defineProperty(ev, 'clipboardData', {
          value: { setData: (_m: string, v: string) => { plain = v; } },
        });
        target.dispatchEvent(ev);
        return { prevented: ev.defaultPrevented, plain };
      };

      const staleOnly = document.createRange();
      staleOnly.selectNodeContents(card0Stale);
      sel.removeAllRanges();
      sel.addRange(staleOnly);
      expect(runCopy(card0Stale)).toEqual({ prevented: false, plain: null });

      const truncOnly = document.createRange();
      truncOnly.selectNodeContents(card0Trunc);
      sel.removeAllRanges();
      sel.addRange(truncOnly);
      expect(runCopy(card0Trunc)).toEqual({ prevented: false, plain: null });

      const truncToCard1 = document.createRange();
      truncToCard1.setStart(card0Trunc, 0);
      truncToCard1.setEnd(card1Row1, card1Row1.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(truncToCard1);
      const crossFromTrunc = runCopy(card0Trunc);
      expect(crossFromTrunc.prevented).toBe(true);
      expect(crossFromTrunc.plain).toContain('src_mod_02_ts');
      expect(crossFromTrunc.plain).not.toContain('src_mod_01_ts');

      const card0ToStale = document.createRange();
      card0ToStale.setStart(card0Row0, 0);
      card0ToStale.setEnd(card1Stale, card1Stale.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(card0ToStale);
      const crossToStale = runCopy(card0Row0);
      expect(crossToStale.prevented).toBe(true);
      expect(crossToStale.plain).toContain('src_mod_01_ts');
      expect(crossToStale.plain).not.toContain('src_mod_02_ts');

      const truncToStale = document.createRange();
      truncToStale.setStart(card0Trunc, 0);
      truncToStale.setEnd(card1Stale, card1Stale.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(truncToStale);
      expect(runCopy(card0Trunc)).toEqual({ prevented: false, plain: null });
      sel.removeAllRanges();
    } finally {
      restoreGeometry();
    }
  });

  it('reconstructs unloaded leading rows when selection starts in .cfc-hh for both same-hunk and cross-hunk copies', async () => {
    const hunk0Lines = Array.from({ length: 300 }, (_, i) => `+const h0_line_${i + 1} = ${i + 1};`);
    const hunk1Lines = Array.from({ length: 12 }, (_, i) => `+const h1_line_${i + 1} = ${i + 1};`);
    const diff = [
      'diff --git a/src/header-start.ts b/src/header-start.ts',
      '--- a/src/header-start.ts',
      '+++ b/src/header-start.ts',
      '@@ -20,3 +20,303 @@',
      ' const h0_ctx_0 = 0;',
      ...hunk0Lines,
      ' const h0_ctx_end_1 = 1;',
      ' const h0_ctx_end_2 = 2;',
      '@@ -400,2 +700,14 @@',
      ' const h1_ctx_0 = 0;',
      ...hunk1Lines,
      ' const h1_ctx_end = 1;',
    ].join('\n');
    const status: GitStatusEntry = {
      branch: 'main',
      ahead: 0,
      behind: 0,
      entries: { 'src/header-start.ts': 'modified' },
      additions: 312,
      deletions: 0,
      head: 'abc1234',
      files: [{
        path: 'src/header-start.ts',
        indexStatus: 'modified',
        worktreeStatus: 'modified',
        uncommittedStats: { additions: 312, deletions: 0 },
      }],
      commits: [],
      refs: [],
      defaultBranch: 'main',
    };
    initClientApi(createFakeKimiWebApi({
      getGitStatus: vi.fn().mockResolvedValue(status),
      getFileDiff: vi.fn().mockResolvedValue({ path: 'src/header-start.ts', diff, truncated: false }),
      readFile: vi.fn().mockResolvedValue({ size: 100 }),
    } as unknown as KimiWebApi));

    const restoreGeometry = installVirtualGeometry(400, 6600);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.scrollTop = 5800;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);

      const hunks = [...host.querySelectorAll<HTMLElement>('.cfc-hunk[data-hunk-id]')];
      expect(hunks.length).toBeGreaterThanOrEqual(2);
      const hunk0 = hunks[0]!;
      const hunk1 = hunks[1]!;
      const hunk0Header = hunk0.querySelector<HTMLElement>('.cfc-hh')!;
      expect(hunk0Header).not.toBeNull();
      expect(hunk0.querySelector('.cdl-row[data-row-index="0"]')).toBeNull();

      const mountedRowInHunk0 = hunk0.querySelector<HTMLElement>('.cdl-row[data-row-index] .cdl-code')!;
      const sel = window.getSelection()!;
      const runCopy = (target: Element): { prevented: boolean; plain: string | null } => {
        let plain: string | null = null;
        const ev = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
        Object.defineProperty(ev, 'clipboardData', {
          value: { setData: (_m: string, v: string) => { plain = v; } },
        });
        target.dispatchEvent(ev);
        return { prevented: ev.defaultPrevented, plain };
      };

      const headerOnly = document.createRange();
      headerOnly.selectNodeContents(hunk0Header);
      sel.removeAllRanges();
      sel.addRange(headerOnly);
      expect(runCopy(hunk0Header)).toEqual({ prevented: false, plain: null });

      const sameHunkRange = document.createRange();
      sameHunkRange.setStart(hunk0Header, 0);
      sameHunkRange.setEnd(mountedRowInHunk0, mountedRowInHunk0.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(sameHunkRange);
      const sameHunkCopy = runCopy(hunk0Header);
      expect(sameHunkCopy.prevented).toBe(true);
      expect(sameHunkCopy.plain).toContain('const h0_ctx_0 = 0;');
      expect(sameHunkCopy.plain).toContain('const h0_line_1 = 1;');

      const hunk1Row2 = hunk1.querySelector<HTMLElement>('.cdl-row[data-row-index="2"] .cdl-code')!;
      const crossHunkRange = document.createRange();
      crossHunkRange.setStart(hunk0Header, 0);
      crossHunkRange.setEnd(hunk1Row2, hunk1Row2.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(crossHunkRange);
      const crossHunkCopy = runCopy(hunk0Header);
      expect(crossHunkCopy.prevented).toBe(true);
      expect(crossHunkCopy.plain).toContain('const h0_ctx_0 = 0;');
      expect(crossHunkCopy.plain).toContain('const h0_line_1 = 1;');
      expect(crossHunkCopy.plain).toContain('const h1_line_2 = 2;');

      const editableInRows = document.createElement('textarea');
      editableInRows.value = 'draft comment text';
      hunk0.querySelector('.cdl-rows')!.append(editableInRows);
      expect(runCopy(editableInRows)).toEqual({ prevented: false, plain: null });
      editableInRows.remove();

      sel.removeAllRanges();
    } finally {
      restoreGeometry();
    }
  });

  it('does not create fake horizontal scrollbars when narrowing a virtualized split diff', async () => {
    const lineCount = 300;
    const diff = [
      'diff --git a/src/split-scroll.ts b/src/split-scroll.ts',
      '--- a/src/split-scroll.ts',
      '+++ b/src/split-scroll.ts',
      `@@ -1,${lineCount} +1,${lineCount} @@`,
      ...Array.from({ length: lineCount }, (_, i) => `-const old_s_${i + 1} = ${i + 1};`),
      ...Array.from({ length: lineCount }, (_, i) => `+const new_s_${i + 1} = ${i + 1};`),
    ].join('\n');
    const status: GitStatusEntry = {
      branch: 'main',
      ahead: 0,
      behind: 0,
      entries: { 'src/split-scroll.ts': 'modified' },
      additions: lineCount,
      deletions: lineCount,
      head: 'abc1234',
      files: [{
        path: 'src/split-scroll.ts',
        indexStatus: 'modified',
        worktreeStatus: 'modified',
        uncommittedStats: { additions: lineCount, deletions: lineCount },
      }],
      commits: [],
      refs: [],
      defaultBranch: 'main',
    };
    initClientApi(createFakeKimiWebApi({
      getGitStatus: vi.fn().mockResolvedValue(status),
      getFileDiff: vi.fn().mockResolvedValue({ path: 'src/split-scroll.ts', diff, truncated: false }),
      readFile: vi.fn().mockResolvedValue({ size: 100 }),
    } as unknown as KimiWebApi));
    changesStore().updatePrefs({ layout: 'split', wrap: false });

    const resizeCallbacks: Array<(entries: ResizeObserverEntry[]) => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: (entries: ResizeObserverEntry[]) => void) { resizeCallbacks.push(cb); }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
    const notifyResize = () => {
      const entries = [{ contentRect: { height: 500, width: 900 } } as ResizeObserverEntry];
      for (const cb of resizeCallbacks) cb(entries);
    };

    let sideClientWidth = 500;
    let overflowingRowIndex = -1;
    const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const origScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('cdl-code') ? sideClientWidth : 900;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.classList.contains('cdl-code')) return 0;
        const row = this.closest<HTMLElement>('[data-row-index]');
        const idx = row ? Number(row.dataset.rowIndex) : -1;
        return idx === overflowingRowIndex ? 720 : sideClientWidth;
      },
    });

    const restoreGeometry = installVirtualGeometry(500, 6200);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);
      expect(host.querySelector('.cdl-hscrolls')).toBeNull();

      sideClientWidth = 350;
      notifyResize();
      await flush(8);
      expect(host.querySelector('.cdl-hscrolls')).toBeNull();

      overflowingRowIndex = 2;
      notifyResize();
      await flush(8);
      expect(host.querySelector('.cdl-hscrolls')).not.toBeNull();

      list.scrollTop = 4000;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);
      expect(host.querySelector('.cdl-srow[data-row-index="2"]')).toBeNull();
      expect(host.querySelector('.cdl-hscrolls')).not.toBeNull();

      sideClientWidth = 800;
      notifyResize();
      await flush(8);
      expect(host.querySelector('.cdl-hscrolls')).toBeNull();
    } finally {
      restoreGeometry();
      if (origClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClientWidth);
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
      if (origScrollWidth) Object.defineProperty(HTMLElement.prototype, 'scrollWidth', origScrollWidth);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
    }
  });

  it('pins a collapsed caret row and hunk across >800px scroll so Click -> Scroll -> Shift+Click works in ChangesPanel', async () => {
    const hunkCount = 40;
    const patchLines: string[] = [
      'diff --git a/src/click-pin.ts b/src/click-pin.ts',
      '--- a/src/click-pin.ts',
      '+++ b/src/click-pin.ts',
    ];
    for (let hIdx = 0; hIdx < hunkCount; hIdx++) {
      const startLine = hIdx * 100 + 1;
      patchLines.push(`@@ -${startLine},6 +${startLine},6 @@`);
      patchLines.push(` ctx_${hIdx}_a`);
      patchLines.push(`-old_${hIdx}_b`);
      patchLines.push(`+new_${hIdx}_b`);
      patchLines.push(` ctx_${hIdx}_c`);
      patchLines.push(` ctx_${hIdx}_d`);
      patchLines.push(` ctx_${hIdx}_e`);
    }
    const status: GitStatusEntry = {
      branch: 'main',
      ahead: 0,
      behind: 0,
      entries: { 'src/click-pin.ts': 'modified' },
      additions: hunkCount,
      deletions: hunkCount,
      head: 'abc1234',
      files: [{
        path: 'src/click-pin.ts',
        indexStatus: 'modified',
        worktreeStatus: 'modified',
        uncommittedStats: { additions: hunkCount, deletions: hunkCount },
      }],
      commits: [],
      refs: [],
      defaultBranch: 'main',
    };
    initClientApi(createFakeKimiWebApi({
      getGitStatus: vi.fn().mockResolvedValue(status),
      getFileDiff: vi.fn().mockResolvedValue({ path: 'src/click-pin.ts', diff: patchLines.join('\n'), truncated: false }),
      readFile: vi.fn().mockResolvedValue({ size: 100 }),
    } as unknown as KimiWebApi));

    const restoreGeometry = installVirtualGeometry(400, hunkCount * 160 + 60);
    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(ChangesPanel, { sessionId: 's1', cwd: '/repo', root: '/repo', roots: ['/repo'] });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const list = host.querySelector<HTMLElement>('.cp-list')!;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);

      const hunk0 = host.querySelector<HTMLElement>('.cfc-hunk[data-hunk-id]')!;
      const hunk0Id = hunk0.dataset.hunkId!;
      const clickTarget = hunk0.querySelector<HTMLElement>('.cdl-row[data-row-index="1"] .cdl-code')!;
      const sel = window.getSelection()!;
      const caret = document.createRange();
      caret.setStart(clickTarget, 0);
      caret.collapse(true);
      sel.removeAllRanges();
      sel.addRange(caret);
      expect(sel.isCollapsed).toBe(true);
      document.dispatchEvent(new Event('selectionchange'));
      await flush(6);

      list.scrollTop = 5500;
      list.dispatchEvent(new Event('scroll'));
      await flush(10);

      const pinnedHunk0 = [...host.querySelectorAll<HTMLElement>('.cfc-hunk[data-hunk-id]')].find(
        (el) => el.dataset.hunkId === hunk0Id,
      );
      expect(pinnedHunk0).toBeDefined();
      const pinnedRow = pinnedHunk0!.querySelector<HTMLElement>('.cdl-row[data-row-index="1"] .cdl-code');
      expect(pinnedRow).not.toBeNull();
      expect(pinnedHunk0!.querySelectorAll('.cdl-row')).toHaveLength(1);
      sel.removeAllRanges();
    } finally {
      restoreGeometry();
    }
  });
});

describe('HighlightedCode virtualization, scrollToLine, copy, selection, font-scale, and file switch', () => {
  it('keeps virtualization opt-in (default false) so transcript DOM search sees all rows in chat tool cards', async () => {
    const lineCount = 200;
    const rawLines = Array.from({ length: lineCount }, (_, i) => `const tool_line_${i + 1} = ${i + 1};`);
    host = document.createElement('div');
    const scroller = document.createElement('div');
    scroller.style.overflowY = 'auto';
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 });
    host.append(scroller);
    document.body.append(host);

    app = createApp({
      render: () => h(HighlightedCode, {
        code: rawLines.join('\n'),
        path: 'src/tool.ts',
        framed: false,
      }),
    });
    app.mount(scroller);
    await flush(8);

    expect(scroller.querySelectorAll('.hl-row')).toHaveLength(lineCount);
    expect(scroller.querySelector('.hl-vspace')).toBeNull();
  });

  it('virtualizes 1,200 lines, advances window on scroll, jumps to line, preserves copy, and cancels stale highlights on path switch', async () => {
    const lineCount = 1200;
    const rawLines = Array.from({ length: lineCount }, (_, i) => `export const line_${i + 1} = ${i + 1};`);
    const code = ref(rawLines.join('\r\n') + '\r\n');
    const path = ref('src/large-engine.ts');
    const lineNumbers = Array.from({ length: lineCount }, (_, i) => i + 1);
    const codeRef = ref<InstanceType<typeof HighlightedCode> | null>(null);

    host = document.createElement('div');
    const scroller = document.createElement('div');
    scroller.className = 'fp-body';
    scroller.style.overflowY = 'auto';
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
      top: 0,
      bottom: 600,
      left: 0,
      right: 800,
      width: 800,
      height: 600,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    host.append(scroller);
    document.body.append(host);

    app = createApp({
      render: () => h(HighlightedCode, {
        ref: codeRef,
        code: code.value,
        path: path.value,
        lineNumbers,
        framed: false,
        virtualize: true,
      }),
    });
    app.mount(scroller);

    const hlRoot = scroller.querySelector<HTMLElement>('.hl-code')!;
    vi.spyOn(hlRoot, 'getBoundingClientRect').mockImplementation(() => ({
      top: -scroller.scrollTop,
      bottom: lineCount * 20 - scroller.scrollTop,
      left: 0,
      right: 800,
      width: 800,
      height: lineCount * 20,
      x: 0,
      y: -scroller.scrollTop,
      toJSON: () => {},
    }));
    scroller.dispatchEvent(new Event('scroll'));
    await flush(10);

    const initialRows = scroller.querySelectorAll<HTMLElement>('.hl-row');
    expect(initialRows.length).toBeGreaterThan(20);
    expect(initialRows.length).toBeLessThan(150);
    expect(scroller.querySelector('.hl-vspace')).not.toBeNull();
    expect(scroller.querySelector('.hl-text span[style*="color"]')).not.toBeNull();

    const hlFirstBefore = initialRows[0]!.dataset.rowIndex;
    const hlLastBefore = initialRows[initialRows.length - 1]!.dataset.rowIndex;
    scroller.scrollTop = 120;
    scroller.dispatchEvent(new Event('scroll'));
    await flush(4);
    const rowsAfterSmallScroll = scroller.querySelectorAll<HTMLElement>('.hl-row');
    expect(rowsAfterSmallScroll[0]!.dataset.rowIndex).toBe(hlFirstBefore);
    expect(rowsAfterSmallScroll[rowsAfterSmallScroll.length - 1]!.dataset.rowIndex).toBe(hlLastBefore);

    codeRef.value!.scrollToLine(800, 'center');
    await flush(8);
    expect(scroller.scrollTop).toBeGreaterThan(15_000);
    const line800 = scroller.querySelector<HTMLElement>('.hl-row[data-line="800"]');
    expect(line800).not.toBeNull();
    expect(line800!.textContent).toContain('line_800');

    const row800Text = line800!.querySelector('.hl-text')!;
    const row801Text = scroller.querySelector<HTMLElement>('.hl-row[data-line="801"] .hl-text')!;
    const range = document.createRange();
    range.setStart(row800Text, 0);
    range.setEnd(row801Text, row801Text.childNodes.length);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    const copied = new Map<string, string>();
    const copyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(copyEvent, 'clipboardData', {
      value: { setData: (mime: string, value: string) => copied.set(mime, value) },
    });
    row800Text.dispatchEvent(copyEvent);
    expect(copyEvent.defaultPrevented).toBe(true);
    expect(copied.get('text/plain')).toBe('export const line_800 = 800;\r\nexport const line_801 = 801;');

    sel.selectAllChildren(hlRoot);
    const allCopied = new Map<string, string>();
    const allEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(allEvent, 'clipboardData', {
      value: { setData: (mime: string, value: string) => allCopied.set(mime, value) },
    });
    hlRoot.dispatchEvent(allEvent);
    expect(allEvent.defaultPrevented).toBe(true);
    expect(allCopied.get('text/plain')).toBe(code.value);
    sel.removeAllRanges();

    const reqBefore = ImmediateHighlightWorker.requests.length;
    path.value = 'src/other.ts';
    code.value = 'export const other = true;\n';
    await flush(8);
    expect(ImmediateHighlightWorker.requests.length).toBeGreaterThan(reqBefore);
  });

  it('keeps HighlightedCode bounded on collapse (clientHeight 600 -> 0) and when mounted hidden (display: none)', async () => {
    const lineCount = 1200;
    const code = Array.from({ length: lineCount }, (_, i) => `const r_${i + 1} = ${i + 1};`).join('\n');
    let currentHeight = 0;
    const resizeCallbacks: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: () => void) { resizeCallbacks.push(cb); }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });

    host = document.createElement('div');
    const scroller = document.createElement('div');
    scroller.style.overflowY = 'auto';
    scroller.style.display = 'none';
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, get: () => currentHeight });
    host.append(scroller);
    document.body.append(host);

    app = createApp({
      render: () => h(HighlightedCode, { code, path: 'src/hidden.ts', framed: false, virtualize: true }),
    });
    app.mount(scroller);
    await flush(8);

    expect(scroller.querySelectorAll('.hl-row')).toHaveLength(0);
    expect(scroller.querySelector('.hl-vspace')).not.toBeNull();

    scroller.style.display = 'block';
    currentHeight = 600;
    for (const cb of resizeCallbacks) cb();
    await flush(8);
    const visibleCount = scroller.querySelectorAll('.hl-row').length;
    expect(visibleCount).toBeGreaterThan(20);
    expect(visibleCount).toBeLessThan(150);

    currentHeight = 0;
    for (const cb of resizeCallbacks) cb();
    scroller.dispatchEvent(new Event('scroll'));
    await flush(8);
    expect(scroller.querySelectorAll('.hl-row').length).toBeLessThan(150);
  });

  it('deep-links FilePreview :line="800" accurately with 18px row height instead of landing off by 20px default', async () => {
    const lineCount = 1200;
    const content = Array.from({ length: lineCount }, (_, i) => `export const item_${i + 1} = ${i + 1};`).join('\n');
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('fp-body') ? 600 : 0;
      },
    });
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('fp-body')) {
        return { top: 0, bottom: 600, left: 0, right: 800, width: 800, height: 600, x: 0, y: 0, toJSON: () => {} };
      }
      const body = this.closest<HTMLElement>('.fp-body');
      const scrollTop = body?.scrollTop ?? 0;
      if (this.classList.contains('hl-code')) {
        return { top: -scrollTop, bottom: lineCount * 18 - scrollTop, left: 0, right: 800, width: 800, height: lineCount * 18, x: 0, y: -scrollTop, toJSON: () => {} };
      }
      if (this.classList.contains('hl-row')) {
        const idx = Number(this.dataset.rowIndex ?? 0);
        const top = idx * 18 - scrollTop;
        return { top, bottom: top + 18, left: 0, right: 800, width: 800, height: 18, x: 0, y: top, toJSON: () => {} };
      }
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => {} };
    });

    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(FilePreview, {
        file: {
          path: 'src/deep.ts',
          content,
          size: content.length,
          mime: 'text/typescript',
          languageId: 'typescript',
          isBinary: false,
          truncated: false,
        },
        loading: false,
        line: 800,
      });
      app.use(clientPinia);
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(14);

      const body = host.querySelector<HTMLElement>('.fp-body')!;
      expect(body.scrollTop).toBeGreaterThan(13_800);
      expect(body.scrollTop).toBeLessThan(14_400);
      const targetRow = host.querySelector<HTMLElement>('.hl-row[data-line="800"]');
      expect(targetRow).not.toBeNull();
      expect(targetRow!.classList.contains('target')).toBe(true);
    } finally {
      rectSpy.mockRestore();
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
    }
  });

  it('pins drag selection endpoints across virtualized bounds and reconstructs full copied and quoted text across gaps', async () => {
    const lineCount = 1200;
    const rawLines = Array.from({ length: lineCount }, (_, i) => `line_${i + 1}_payload`);
    const code = rawLines.join('\r\n');
    const origRangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect');
    Object.defineProperty(Range.prototype, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({ top: 40, bottom: 60, left: 20, right: 200, width: 180, height: 20, x: 20, y: 40, toJSON: () => {} }),
    });
    host = document.createElement('div');
    host.className = 'file-preview';
    const scroller = document.createElement('div');
    scroller.className = 'fp-body';
    scroller.style.overflowY = 'auto';
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 600, left: 0, right: 800, width: 800, height: 600, x: 0, y: 0, toJSON: () => {},
    });
    host.append(scroller);
    document.body.append(host);

    try {
      app = createApp({
        render: () => h(HighlightedCode, {
          code,
          path: 'src/select.ts',
          lineNumbers: Array.from({ length: lineCount }, (_, i) => i + 1),
          framed: false,
          virtualize: true,
        }),
      });
      app.mount(scroller);

      const hlRoot = scroller.querySelector<HTMLElement>('.hl-code')!;
      vi.spyOn(hlRoot, 'getBoundingClientRect').mockImplementation(() => ({
        top: -scroller.scrollTop, bottom: lineCount * 20 - scroller.scrollTop, left: 0, right: 800, width: 800, height: lineCount * 20, x: 0, y: -scroller.scrollTop, toJSON: () => {},
      }));
      scroller.dispatchEvent(new Event('scroll'));
      await flush(10);

      const firstTextNode = (el: HTMLElement): Text => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode() as Text | null;
        while (node && node.data.length === 0) node = walker.nextNode() as Text | null;
        return node!;
      };

      const row5Text = scroller.querySelector<HTMLElement>('.hl-row[data-row-index="5"] .hl-text')!;
      const row6Text = scroller.querySelector<HTMLElement>('.hl-row[data-row-index="6"] .hl-text')!;
      const sel = window.getSelection()!;
      const initialRange = document.createRange();
      initialRange.setStart(firstTextNode(row5Text), 0);
      initialRange.setEnd(firstTextNode(row6Text), 4);
      sel.removeAllRanges();
      sel.addRange(initialRange);
      document.dispatchEvent(new Event('selectionchange'));
      await flush(4);

      scroller.scrollTop = 12_000;
      scroller.dispatchEvent(new Event('scroll'));
      await flush(8);
      const pinnedRow5 = scroller.querySelector<HTMLElement>('.hl-row[data-row-index="5"] .hl-text');
      const row600 = scroller.querySelector<HTMLElement>('.hl-row[data-row-index="600"] .hl-text');
      expect(pinnedRow5).not.toBeNull();
      expect(row600).not.toBeNull();

      const wideRange = document.createRange();
      wideRange.setStart(firstTextNode(pinnedRow5!), 5);
      wideRange.setEnd(firstTextNode(row600!), 8);
      sel.removeAllRanges();
      sel.addRange(wideRange);
      document.dispatchEvent(new Event('selectionchange'));
      await flush(4);

      const copied = new Map<string, string>();
      const copyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(copyEvent, 'clipboardData', {
        value: { setData: (mime: string, value: string) => copied.set(mime, value) },
      });
      hlRoot.dispatchEvent(copyEvent);
      expect(copyEvent.defaultPrevented).toBe(true);
      const expected = [
        rawLines[5]!.slice(5),
        ...rawLines.slice(6, 600),
        rawLines[600]!.slice(0, 8),
      ].join('\r\n');
      expect(copied.get('text/plain')).toBe(expected);

      const quoteAnchor = selectionQuoteAnchor(sel, PANEL_QUOTE_CONTAINER);
      expect(quoteAnchor).not.toBeNull();
      expect(quoteAnchor!.quote).toBe(expected);
      sel.removeAllRanges();
    } finally {
      if (origRangeRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', origRangeRect);
      else Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
    }
  });

  it('re-measures cached rowHeight when data-font-scale changes', async () => {
    const lineCount = 500;
    const code = Array.from({ length: lineCount }, (_, i) => `const scale_${i} = ${i};`).join('\n');
    let measuredRowH = 18;
    host = document.createElement('div');
    const scroller = document.createElement('div');
    scroller.style.overflowY = 'auto';
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 });
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 400, left: 0, right: 800, width: 800, height: 400, x: 0, y: 0, toJSON: () => {},
    });
    host.append(scroller);
    document.body.append(host);

    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === scroller) {
        return { top: 0, bottom: 400, left: 0, right: 800, width: 800, height: 400, x: 0, y: 0, toJSON: () => {} };
      }
      if (this.classList.contains('hl-code')) {
        return { top: 0, bottom: lineCount * measuredRowH, left: 0, right: 800, width: 800, height: lineCount * measuredRowH, x: 0, y: 0, toJSON: () => {} };
      }
      if (this.classList.contains('hl-row')) {
        return { top: 0, bottom: measuredRowH, left: 0, right: 800, width: 800, height: measuredRowH, x: 0, y: 0, toJSON: () => {} };
      }
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => {} };
    });

    try {
      app = createApp({
        render: () => h(HighlightedCode, { code, path: 'src/scale.ts', framed: false, virtualize: true }),
      });
      app.mount(scroller);
      await flush(10);

      const spaceAfterHeight = () => {
        const spacers = [...scroller.querySelectorAll<HTMLElement>('.hl-vspace')];
        return Number.parseFloat(spacers.at(-1)?.style.height ?? '0');
      };
      const mountedAt18 = scroller.querySelectorAll('.hl-row').length;
      const expectedTotal18 = mountedAt18 * 18 + spaceAfterHeight();
      expect(expectedTotal18).toBe(lineCount * 18);

      measuredRowH = 24;
      document.documentElement.dataset['fontScale'] = 'xlarge';
      await flush(10);

      const mountedAt24 = scroller.querySelectorAll('.hl-row').length;
      const expectedTotal24 = mountedAt24 * 24 + spaceAfterHeight();
      expect(expectedTotal24).toBe(lineCount * 24);
    } finally {
      rectSpy.mockRestore();
    }
  });

  it('immediately clears stale tokens when code changes with the same path (e.g. entry.json)', async () => {
    const code = ref('{"old": 1}');
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(HighlightedCode, { code: code.value, path: 'entry.json', framed: false }),
    });
    app.mount(host);
    await flush(10);
    expect(host.querySelector('.hl-code')!.textContent).toContain('"old": 1');
    expect(host.querySelector('.hl-text span[style*="color"]')).not.toBeNull();

    code.value = '{"fresh": 2}';
    await nextTick();
    expect(host.querySelector('.hl-code')!.textContent).toContain('"fresh": 2');
    expect(host.querySelector('.hl-code')!.textContent).not.toContain('"old": 1');
  });

  it('pins a collapsed caret row across >800px scroll so Click -> Scroll -> Shift+Click works in HighlightedCode', async () => {
    const lineCount = 1200;
    const rawLines = Array.from({ length: lineCount }, (_, i) => `const click_row_${i + 1} = ${i + 1};`);
    host = document.createElement('div');
    const scroller = document.createElement('div');
    scroller.style.overflowY = 'auto';
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 });
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 400, left: 0, right: 800, width: 800, height: 400, x: 0, y: 0, toJSON: () => {},
    });
    host.append(scroller);
    document.body.append(host);

    app = createApp({
      render: () => h(HighlightedCode, {
        code: rawLines.join('\n'),
        path: 'src/click.ts',
        framed: false,
        virtualize: true,
      }),
    });
    app.mount(scroller);

    const hlRoot = scroller.querySelector<HTMLElement>('.hl-code')!;
    vi.spyOn(hlRoot, 'getBoundingClientRect').mockImplementation(() => ({
      top: -scroller.scrollTop, bottom: lineCount * 20 - scroller.scrollTop, left: 0, right: 800, width: 800, height: lineCount * 20, x: 0, y: -scroller.scrollTop, toJSON: () => {},
    }));
    scroller.dispatchEvent(new Event('scroll'));
    await flush(10);

    const row5Text = scroller.querySelector<HTMLElement>('.hl-row[data-row-index="5"] .hl-text')!;
    const sel = window.getSelection()!;
    const caret = document.createRange();
    caret.setStart(row5Text, 0);
    caret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caret);
    expect(sel.isCollapsed).toBe(true);
    document.dispatchEvent(new Event('selectionchange'));
    await flush(6);

    scroller.scrollTop = 12_000;
    scroller.dispatchEvent(new Event('scroll'));
    await flush(10);

    const pinnedRow5 = scroller.querySelector<HTMLElement>('.hl-row[data-row-index="5"] .hl-text');
    const row600 = scroller.querySelector<HTMLElement>('.hl-row[data-row-index="600"] .hl-text');
    expect(pinnedRow5).not.toBeNull();
    expect(scroller.querySelector('.hl-row[data-row-index="10"]')).toBeNull();
    expect(row600).not.toBeNull();

    const extended = document.createRange();
    extended.setStart(pinnedRow5!, 0);
    extended.setEnd(row600!, row600!.childNodes.length);
    sel.removeAllRanges();
    sel.addRange(extended);
    const copied = new Map<string, string>();
    const copyEvent = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(copyEvent, 'clipboardData', {
      value: { setData: (m: string, v: string) => copied.set(m, v) },
    });
    hlRoot.dispatchEvent(copyEvent);
    expect(copyEvent.defaultPrevented).toBe(true);
    expect(copied.get('text/plain')).toBe(rawLines.slice(5, 601).join('\n'));
    sel.removeAllRanges();
  });

  it('binds .http-body instead of unconstrained .http-code when virtualizing InspectorHttpDetail JSON', async () => {
    const payload = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`field_${i}`, `value_${i}`]));
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.classList.contains('http-body')) return 320;
        if (this.classList.contains('http-code')) return 9000;
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.classList.contains('http-body')) return 9000;
        if (this.classList.contains('http-code')) return 9000;
        return 0;
      },
    });
    const origGetComputedStyle = window.getComputedStyle;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
      const base = origGetComputedStyle(el);
      if (el instanceof HTMLElement && el.classList.contains('http-code')) {
        return new Proxy(base, {
          get(target, prop) {
            if (prop === 'overflowY') return 'auto';
            if (prop === 'maxHeight') return 'none';
            if (prop === 'flexGrow') return '0';
            const value = Reflect.get(target, prop);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      }
      if (el instanceof HTMLElement && el.classList.contains('http-body')) {
        return new Proxy(base, {
          get(target, prop) {
            if (prop === 'overflowY') return 'auto';
            if (prop === 'minHeight') return '0px';
            if (prop === 'flexGrow') return '1';
            const value = Reflect.get(target, prop);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      }
      return base;
    });

    try {
      host = document.createElement('div');
      document.body.append(host);
      app = createApp(InspectorHttpDetail, {
        exchange: {
          requestId: 'req-1',
          method: 'POST',
          path: '/api/v1/test',
          status: 200,
          statusText: 'OK',
          sentAt: 1000,
          endedAt: 1100,
          durationMs: 100,
          cancelled: false,
          responseBody: payload,
        },
        now: 1100,
        tab: 'response',
      });
      app.use(createKimiI18n({ locale: 'en' }));
      app.provide(IconResolverKey, (name) => () => h('svg', { 'data-icon': name }));
      app.mount(host);
      await flush(12);

      const mountedRows = host.querySelectorAll('.hl-row').length;
      expect(mountedRows).toBeGreaterThan(20);
      expect(mountedRows).toBeLessThan(150);
      expect(host.querySelector('.hl-vspace')).not.toBeNull();
    } finally {
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientHeight');
      if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', origScrollHeight);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
    }
  });

  it('invalidates wrapped rowHeight and charsPerLine when font preferences mutate documentElement.style', async () => {
    const lineCount = 400;
    const rawLines = Array.from({ length: lineCount }, () => 'x'.repeat(60));
    let measuredRowH = 18;
    let computedFontPx = '12px';
    let computedLinePx = '18px';

    host = document.createElement('div');
    const scroller = document.createElement('div');
    scroller.style.overflowY = 'auto';
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 });
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 400, left: 0, right: 600, width: 600, height: 400, x: 0, y: 0, toJSON: () => {},
    });
    host.append(scroller);
    document.body.append(host);

    const origClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('hl-code') ? 600 : 0;
      },
    });
    const origGetComputedStyle = window.getComputedStyle;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
      const base = origGetComputedStyle(el);
      if (el instanceof HTMLElement && el.classList.contains('hl-code')) {
        return new Proxy(base, {
          get(target, prop) {
            if (prop === 'fontSize') return computedFontPx;
            if (prop === 'lineHeight') return computedLinePx;
            const value = Reflect.get(target, prop);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
      }
      return base;
    });
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === scroller) return { top: 0, bottom: 400, left: 0, right: 600, width: 600, height: 400, x: 0, y: 0, toJSON: () => {} };
      if (this.classList.contains('hl-code')) return { top: 0, bottom: lineCount * measuredRowH, left: 0, right: 600, width: 600, height: lineCount * measuredRowH, x: 0, y: 0, toJSON: () => {} };
      if (this.classList.contains('hl-row')) return { top: 0, bottom: measuredRowH, left: 0, right: 600, width: 600, height: measuredRowH, x: 0, y: 0, toJSON: () => {} };
      return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => {} };
    });

    try {
      app = createApp({
        render: () => h(HighlightedCode, {
          code: rawLines.join('\n'),
          path: 'src/wrap-font.ts',
          framed: false,
          wrap: true,
          virtualize: true,
        }),
      });
      app.mount(scroller);
      await flush(10);

      const spaceAfterHeight = () => {
        const spacers = [...scroller.querySelectorAll<HTMLElement>('.hl-vspace')];
        return Number.parseFloat(spacers.at(-1)?.style.height ?? '0');
      };
      const totalAt18 = scroller.querySelectorAll('.hl-row').length * 18 + spaceAfterHeight();
      expect(totalAt18).toBe(lineCount * 18);

      measuredRowH = 52;
      computedFontPx = '18px';
      computedLinePx = '26px';
      document.documentElement.style.setProperty('--user-font-mono', '"Fira Code"');
      document.documentElement.style.setProperty('--user-code-size', '18px');
      await flush(12);

      const totalAt26 = scroller.querySelectorAll('.hl-row').length * 52 + spaceAfterHeight();
      expect(totalAt26).toBe(lineCount * 52);
    } finally {
      rectSpy.mockRestore();
      if (origClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', origClientWidth);
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
    }
  });

  it('cancels a pending throttled same-path highlight when KeepAlive deactivates and resumes on reactivation', async () => {
    vi.useFakeTimers();
    const show = ref(true);
    const code = ref('{"old": 1}');
    host = document.createElement('div');
    document.body.append(host);

    app = createApp({
      render: () => h(KeepAlive, null, {
        default: () => (show.value ? h(HighlightedCode, { code: code.value, path: 'entry.json', framed: false }) : null),
      }),
    });
    app.mount(host);
    await nextTick();
    await Promise.resolve();
    await Promise.resolve();
    expect(ImmediateHighlightWorker.requests).toHaveLength(1);

    code.value = '{"fresh": 2}';
    await nextTick();
    show.value = false;
    await nextTick();

    vi.advanceTimersByTime(500);
    await nextTick();
    await Promise.resolve();
    expect(ImmediateHighlightWorker.requests).toHaveLength(1);

    show.value = true;
    await nextTick();
    await Promise.resolve();
    expect(ImmediateHighlightWorker.requests).toHaveLength(2);
    expect(ImmediateHighlightWorker.requests[1]!.blocks[0]!.lines).toEqual(['{"fresh": 2}']);
  });
});
