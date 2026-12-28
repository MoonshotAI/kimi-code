// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

import { createApp, h, nextTick, ref } from 'vue';
import { createKimiI18n } from '../../../src/renderer/i18n';
import TranscriptSearch from '../../../src/renderer/components/chat/TranscriptSearch.vue';
import type { ChatTurn } from '../../../src/renderer/core/client/types';
import { compileSearchSegments, MAX_MATCHES } from '../../../src/renderer/core/lib';
import { stubBrowser } from './helpers/conversationRig';
import { msg, press, settle, typeInto } from './helpers/dom';

class FakeHighlight {
  readonly ranges: Range[] = [];
  add(range: Range): void {
    this.ranges.push(range);
  }
}

const highlights = new Map<string, FakeHighlight>();
let cleanupApp: (() => void) | null = null;

function buildPane(mountedRows: Record<string, HTMLElement>): { pane: HTMLElement; list: HTMLElement } {
  const pane = document.createElement('div');
  pane.className = 'panes';
  const chat = document.createElement('div');
  chat.className = 'chat';
  const list = document.createElement('div');
  list.className = 'transcript-list';
  for (const [key, row] of Object.entries(mountedRows)) {
    row.setAttribute('data-row-key', key);
    list.append(row);
  }
  chat.append(list);
  pane.append(chat);
  document.body.append(pane);
  return { pane, list };
}

function makeRow(key: string, text: string): HTMLElement {
  const row = document.createElement('div');
  row.setAttribute('data-row-key', key);
  const p = document.createElement('p');
  p.textContent = text;
  row.append(p);
  return row;
}

function mountSearch(options: {
  pane: HTMLElement;
  turns: ChatTurn[];
  sessionId?: string;
  reveal?: (range: Range, opts?: { smooth?: boolean }) => void;
  revealTurn?: (id: string) => Promise<HTMLElement | null>;
  releaseTurn?: () => void;
  getTurnSearchIndex?: (turn: ChatTurn, index: number) => ReturnType<typeof compileSearchSegments>;
  getTurnSearchSignature?: (turn: ChatTurn, index: number) => string | null;
}) {
  const host = document.createElement('div');
  document.body.append(host);
  const turnsRef = ref(options.turns);
  const sessionIdRef = ref(options.sessionId ?? 'session-a');
  const i18n = createKimiI18n({ locale: 'en' });
  const app = createApp({
    setup() {
      return () =>
        h(TranscriptSearch, {
          pane: options.pane,
          sessionId: sessionIdRef.value,
          turns: turnsRef.value,
          reveal: options.reveal ?? vi.fn(),
          revealTurn: options.revealTurn,
          releaseTurn: options.releaseTurn,
          getTurnSearchIndex: options.getTurnSearchIndex,
          getTurnSearchSignature: options.getTurnSearchSignature,
        });
    },
  });
  app.use(i18n);
  app.mount(host);
  cleanupApp = () => {
    app.unmount();
    host.remove();
    options.pane.remove();
  };
  const input = () => host.querySelector<HTMLInputElement>(`input[placeholder="${msg('conversation.search.placeholder')}"]`)!;
  const status = () => host.querySelector('[role="status"]:not([aria-label])')?.textContent ?? '';
  return { host, input, status, turnsRef, sessionIdRef };
}

beforeEach(() => {
  stubBrowser();
  highlights.clear();
  vi.stubGlobal('CSS', { highlights });
  vi.stubGlobal('Highlight', FakeHighlight);
});

afterEach(() => {
  cleanupApp?.();
  cleanupApp = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TranscriptSearch virtualized edge cases', () => {
  it('lands on the last match when stepping backward into an unmounted turn whose mounted DOM yields more matches than estimated', async () => {
    const turns: ChatTurn[] = [
      { id: 't0', role: 'assistant', no: 1, text: 'alpha' },
      { id: 't1', role: 'assistant', no: 2, text: 'alpha at tail' },
    ];
    const row1 = makeRow('t1', 'alpha at tail');
    const { pane, list } = buildPane({ t1: row1 });
    const reveal = vi.fn();
    const revealTurn = vi.fn(async (id: string) => {
      const row0 = makeRow(id, 'first alpha, second alpha, third alpha');
      list.prepend(row0);
      return row0;
    });
    const { input, status } = mountSearch({
      pane,
      turns,
      reveal,
      revealTurn,
      getTurnSearchIndex: (turn) =>
        compileSearchSegments([{ text: turn.id === 't0' ? 'alpha' : 'alpha at tail', gapBefore: true }]),
      getTurnSearchSignature: (turn) => turn.id,
    });
    await nextTick();

    typeInto(input(), 'alpha');
    press(input(), 'Enter');
    await settle();
    expect(status()).toBe('2/2 results');

    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await settle();
    expect(revealTurn).toHaveBeenCalledWith('t0');
    expect(status()).toBe('3/4 results');
    expect(reveal).toHaveBeenLastCalledWith(expect.any(Range), { smooth: false });

    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await settle();
    expect(status()).toBe('2/4 results');

    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await settle();
    expect(status()).toBe('1/4 results');
  });

  it('clears navigatingTurn and releases the pending turn when a mounted match supersedes an in-flight offscreen jump', async () => {
    vi.useFakeTimers();
    const turns: ChatTurn[] = [
      { id: 't0', role: 'assistant', no: 1, text: 'beacon zero' },
      { id: 't1', role: 'assistant', no: 2, text: 'beacon one and beacon two' },
    ];
    const row1 = makeRow('t1', 'beacon one and beacon two');
    const { pane } = buildPane({ t1: row1 });
    let resolveJump!: (el: HTMLElement | null) => void;
    const revealTurn = vi.fn(
      () =>
        new Promise<HTMLElement | null>((resolve) => {
          resolveJump = resolve;
        }),
    );
    const releaseTurn = vi.fn();
    const { input, status } = mountSearch({
      pane,
      turns,
      revealTurn,
      releaseTurn,
      getTurnSearchIndex: (turn) => compileSearchSegments([{ text: turn.text, gapBefore: true }]),
      getTurnSearchSignature: (turn) => turn.id,
    });
    await nextTick();

    typeInto(input(), 'beacon');
    press(input(), 'Enter');
    await nextTick();
    expect(status()).toBe('2/3 results');
    releaseTurn.mockClear();

    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await nextTick();
    expect(revealTurn).toHaveBeenCalledWith('t0');

    const extra = document.createElement('span');
    extra.textContent = ' and beacon three';
    row1.append(extra);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(450);
    expect(status()).toBe('1/3 results');

    press(input(), 'Enter');
    await nextTick();
    expect(releaseTurn).toHaveBeenCalledTimes(1);

    resolveJump(null);
    await Promise.resolve();
    await nextTick();

    await vi.advanceTimersByTimeAsync(500);
    expect(status()).toBe('2/4 results');
  });

  it('re-collects disconnected Shadow DOM ranges after code block enhancement or theme re-render', async () => {
    vi.useFakeTimers();
    const turns: ChatTurn[] = [{ id: 't0', role: 'assistant', no: 1, text: 'lantern' }];
    const row0 = document.createElement('div');
    const host = document.createElement('diffs-container');
    const shadow = host.attachShadow({ mode: 'open' });
    const pre1 = document.createElement('pre');
    pre1.style.whiteSpace = 'pre';
    pre1.textContent = 'const lantern = 1;';
    shadow.append(pre1);
    row0.append(host);

    const { pane } = buildPane({ t0: row0 });
    const { input } = mountSearch({
      pane,
      turns,
      getTurnSearchIndex: () => compileSearchSegments([{ text: 'const lantern = 1;', gapBefore: true }]),
      getTurnSearchSignature: () => 't0',
    });
    await nextTick();

    typeInto(input(), 'lantern');
    press(input(), 'Enter');
    await nextTick();
    const initialRange = highlights.get('kimi-transcript-search')?.ranges[0];
    expect(initialRange?.startContainer.isConnected).toBe(true);

    pre1.remove();
    const pre2 = document.createElement('pre');
    pre2.style.whiteSpace = 'pre';
    pre2.textContent = 'const lantern = 2;';
    shadow.append(pre2);
    expect(initialRange?.collapsed).toBe(true);

    pane.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(200);
    const refreshedRange = highlights.get('kimi-transcript-search')?.ranges[0];
    expect(refreshedRange?.collapsed).toBe(false);
    expect(refreshedRange?.startContainer.isConnected).toBe(true);
    expect(refreshedRange?.startContainer.textContent).toBe('const lantern = 2;');
  });

  it('never exceeds MAX_MATCHES when revealing an unmounted turn or refreshing mounted rows near the cap', async () => {
    const turns: ChatTurn[] = [
      { id: 't0', role: 'assistant', no: 1, text: 'zz '.repeat(999).trim() },
      { id: 't1', role: 'assistant', no: 2, text: 'zz' },
    ];
    const row0 = makeRow('t0', 'zz '.repeat(999).trim());
    const { pane, list } = buildPane({ t0: row0 });
    const revealTurn = vi.fn(async (id: string) => {
      const row1 = makeRow(id, 'zz zz zz zz zz');
      list.append(row1);
      return row1;
    });
    const { input, status } = mountSearch({
      pane,
      turns,
      revealTurn,
      getTurnSearchIndex: (turn) => compileSearchSegments([{ text: turn.text, gapBefore: true }]),
      getTurnSearchSignature: (turn) => turn.id,
    });
    await nextTick();

    typeInto(input(), 'zz');
    press(input(), 'Enter');
    await settle();
    expect(status()).toBe(`1/${MAX_MATCHES} results`);

    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await settle();
    expect(status()).toBe(`${MAX_MATCHES}/${MAX_MATCHES}+ results`);
  });

  it('ignores scroll-period chrome and virtualized row mutations while still reacting to content and state mutations', async () => {
    vi.useFakeTimers();
    const turns: ChatTurn[] = [
      { id: 't0', role: 'assistant', no: 1, text: 'needle in zero' },
      { id: 't1', role: 'assistant', no: 2, text: 'needle in one' },
    ];
    const row0 = makeRow('t0', 'needle in zero');
    const scrollbar = document.createElement('div');
    scrollbar.className = 'md-code-scrollbar';
    const thumb = document.createElement('span');
    thumb.className = 'md-code-scrollbar-thumb';
    scrollbar.append(thumb);
    const tableHost = document.createElement('div');
    tableHost.className = 'md-table-scroll-host';
    const tableActions = document.createElement('div');
    tableActions.className = 'md-table-actions';
    const tableBtn = document.createElement('button');
    tableActions.append(tableBtn);
    tableHost.append(tableActions);
    row0.append(scrollbar, tableHost);

    const { pane, list } = buildPane({ t0: row0 });
    const spacer = document.createElement('div');
    spacer.className = 'transcript-space';
    list.append(spacer);

    const getTurnSearchIndex = vi.fn((turn: ChatTurn) =>
      compileSearchSegments([{ text: turn.text, gapBefore: true }]),
    );
    const getTurnSearchSignature = vi.fn((turn: ChatTurn) => turn.id);
    const { input, status } = mountSearch({
      pane,
      turns,
      getTurnSearchIndex,
      getTurnSearchSignature,
    });
    await nextTick();

    typeInto(input(), 'needle');
    press(input(), 'Enter');
    await nextTick();
    expect(status()).toBe('1/2 results');

    getTurnSearchIndex.mockClear();
    getTurnSearchSignature.mockClear();

    await vi.advanceTimersByTimeAsync(2000);
    spacer.style.height = '180px';
    list.style.minHeight = '640px';
    scrollbar.style.width = '120px';
    thumb.style.transform = 'translateX(20px)';
    tableActions.style.left = '606px';
    tableHost.classList.add('md-table-scrolling');
    const anchorComment = document.createComment('v-if');
    list.append(anchorComment);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(2000);
    expect(getTurnSearchIndex).not.toHaveBeenCalled();
    expect(getTurnSearchSignature).not.toHaveBeenCalled();

    pane.dispatchEvent(new Event('scroll'));
    const virtualRow = makeRow('t1', 'needle in one');
    list.append(virtualRow);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(2000);
    expect(getTurnSearchIndex).not.toHaveBeenCalled();
    expect(highlights.get('kimi-transcript-search')?.ranges).toHaveLength(2);

    const extra = document.createElement('p');
    extra.textContent = 'another needle';
    row0.append(extra);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(500);
    expect(status()).toBe('1/3 results');

    const hiddenHost = document.createElement('div');
    hiddenHost.setAttribute('data-markstream-host-hidden', 'true');
    hiddenHost.textContent = 'revealed needle';
    row0.append(hiddenHost);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(500);
    expect(status()).toBe('1/3 results');

    hiddenHost.removeAttribute('data-markstream-host-hidden');
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(50);
    expect(status()).toBe('1/4 results');
  });

  it('does not poison domCountCache with 0 when a model-matched turn mounts before async content renders', async () => {
    vi.useFakeTimers();
    const turns: ChatTurn[] = [
      { id: 't0', role: 'assistant', no: 1, text: 'formula alpha' },
      { id: 't1', role: 'assistant', no: 2, text: 'anchor alpha' },
    ];
    const row1 = makeRow('t1', 'anchor alpha');
    const { pane, list } = buildPane({ t1: row1 });
    let mountedAsyncRow: HTMLElement | null = null;
    const revealTurn = vi.fn(async (id: string) => {
      const row0 = document.createElement('div');
      row0.setAttribute('data-row-key', id);
      list.prepend(row0);
      mountedAsyncRow = row0;
      return row0;
    });
    const { input, status } = mountSearch({
      pane,
      turns,
      revealTurn,
      getTurnSearchIndex: (turn) => compileSearchSegments([{ text: turn.text, gapBefore: true }]),
      getTurnSearchSignature: (turn) => turn.id,
    });
    await nextTick();

    typeInto(input(), 'alpha');
    press(input(), 'Enter');
    await nextTick();
    expect(status()).toBe('2/2 results');

    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await Promise.resolve();
    await nextTick();
    await Promise.resolve();
    expect(revealTurn).toHaveBeenCalledWith('t0');
    expect(mountedAsyncRow).not.toBeNull();

    mountedAsyncRow!.remove();
    press(input(), 'Enter');
    typeInto(input(), 'alpha');
    press(input(), 'Enter');
    await nextTick();
    expect(status()).toBe('2/2 results');

    list.prepend(mountedAsyncRow!);
    const renderedFormula = document.createElement('span');
    renderedFormula.textContent = 'formula alpha';
    mountedAsyncRow!.append(renderedFormula);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(500);
    expect(status()).toBe('2/2 results');
    expect(highlights.get('kimi-transcript-search')?.ranges).toHaveLength(2);
  });

  it('detects MAX_MATCHES cross-turn and post-list truncation at the exact 1000 boundary', async () => {
    const exactTurns: ChatTurn[] = [
      { id: 't0', role: 'assistant', no: 1, text: 'zz '.repeat(600).trim() },
      { id: 't1', role: 'assistant', no: 2, text: 'zz '.repeat(400).trim() },
      { id: 't2', role: 'assistant', no: 3, text: 'no match here' },
    ];
    const { pane, list } = buildPane({ t0: makeRow('t0', exactTurns[0]!.text) });
    const { input, status, turnsRef } = mountSearch({
      pane,
      turns: exactTurns,
      getTurnSearchIndex: (turn) => compileSearchSegments([{ text: turn.text, gapBefore: true }]),
      getTurnSearchSignature: (turn) => turn.id,
    });
    await nextTick();

    typeInto(input(), 'zz');
    press(input(), 'Enter');
    await settle();
    expect(status()).toBe(`1/${MAX_MATCHES} results`);

    turnsRef.value = [
      exactTurns[0]!,
      exactTurns[1]!,
      { id: 't2', role: 'assistant', no: 3, text: 'zz' },
    ];
    await settle();
    typeInto(input(), 'zz');
    press(input(), 'Enter');
    await settle();
    expect(status()).toBe(`1/${MAX_MATCHES}+ results`);

    const row2 = makeRow('t2', 'zz');
    list.append(row2);
    await settle();
    typeInto(input(), 'zz');
    press(input(), 'Enter');
    await settle();
    expect(status()).toBe(`1/${MAX_MATCHES}+ results`);
    row2.remove();

    turnsRef.value = exactTurns;
    const queued = document.createElement('div');
    queued.textContent = 'zz';
    list.parentElement!.append(queued);
    await settle();
    typeInto(input(), 'zz');
    press(input(), 'Enter');
    await settle();
    expect(status()).toBe(`1/${MAX_MATCHES}+ results`);
  });

  it('refreshes matches and updates domCountCache when a mounted details element toggles open', async () => {
    vi.useFakeTimers();
    Object.defineProperty(Range.prototype, 'getClientRects', {
      configurable: true,
      value(this: Range) {
        let el: Element | null =
          this.startContainer instanceof Element ? this.startContainer : this.startContainer.parentElement;
        while (el !== null) {
          const parent = el.parentElement;
          if (parent instanceof HTMLDetailsElement && !parent.open) {
            const summary = [...parent.children].find((child) => child.tagName === 'SUMMARY');
            if (el !== summary) return [];
          }
          el = parent;
        }
        return [{ x: 0, y: 0, top: 0, left: 0, width: 100, height: 20, right: 100, bottom: 20, toJSON: () => ({}) }];
      },
    });
    const turns: ChatTurn[] = [{ id: 't0', role: 'assistant', no: 1, text: 'hidden secret' }];
    const row0 = document.createElement('div');
    row0.setAttribute('data-row-key', 't0');
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Toggle me';
    const body = document.createElement('p');
    body.textContent = 'hidden secret';
    details.append(summary, body);
    row0.append(details);
    const { pane } = buildPane({ t0: row0 });

    const { input, status } = mountSearch({
      pane,
      turns,
      getTurnSearchIndex: () => compileSearchSegments([{ text: 'hidden secret', gapBefore: true }]),
      getTurnSearchSignature: () => 't0',
    });
    await nextTick();

    typeInto(input(), 'hidden secret');
    press(input(), 'Enter');
    await nextTick();
    expect(status()).toBe('No results');

    details.open = true;
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(450);
    expect(status()).toBe('1/1 results');

    details.open = false;
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(450);
    expect(status()).toBe('No results');

    row0.remove();
    typeInto(input(), 'hidden secret');
    press(input(), 'Enter');
    await nextTick();
    expect(status()).toBe('No results');
  });

  it('resets stale groups anchor synchronously when switching sessions with overlapping turn IDs', async () => {
    const turnsA: ChatTurn[] = [{ id: 't0', role: 'assistant', no: 1, text: 'echo one echo two echo three' }];
    const turnsB: ChatTurn[] = [{ id: 't0', role: 'assistant', no: 1, text: 'echo alpha echo beta echo gamma' }];
    const row0 = makeRow('t0', turnsA[0]!.text);
    const { pane, list } = buildPane({ t0: row0 });
    const { input, status, turnsRef, sessionIdRef } = mountSearch({
      pane,
      sessionId: 'session-a',
      turns: turnsA,
      getTurnSearchIndex: (turn) => compileSearchSegments([{ text: turn.text, gapBefore: true }]),
      getTurnSearchSignature: (turn) => `${sessionIdRef.value}:${turn.id}`,
    });
    await nextTick();

    typeInto(input(), 'echo');
    press(input(), 'Enter');
    await settle();
    press(input(), 'Enter');
    press(input(), 'Enter');
    await settle();
    expect(status()).toBe('3/3 results');

    row0.remove();
    list.append(makeRow('t0', turnsB[0]!.text));
    turnsRef.value = turnsB;
    sessionIdRef.value = 'session-b';
    await settle();
    expect(status()).toBe('1/3 results');
  });

  it('refreshes on the next animation frame when code enhancement becomes ready or active range disconnects', async () => {
    vi.useFakeTimers();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});

    const turns: ChatTurn[] = [{ id: 't0', role: 'assistant', no: 1, text: 'const beacon = 1;' }];
    const row0 = document.createElement('div');
    row0.setAttribute('data-row-key', 't0');
    const codeBlock = document.createElement('div');
    codeBlock.className = 'code-block-container';
    codeBlock.setAttribute('data-markstream-enhancement-state', 'pending');
    const editor = document.createElement('div');
    editor.className = 'code-editor-container';
    editor.setAttribute('data-markstream-host-hidden', 'true');
    const diffs = document.createElement('diffs-container');
    const shadow = diffs.attachShadow({ mode: 'open' });
    const enhancedPre = document.createElement('pre');
    enhancedPre.style.whiteSpace = 'pre';
    enhancedPre.textContent = 'const beacon = 1;';
    shadow.append(enhancedPre);
    editor.append(diffs);
    const fallback = document.createElement('pre');
    fallback.className = 'code-pre-fallback';
    fallback.style.whiteSpace = 'pre';
    fallback.textContent = 'const beacon = 1;';
    codeBlock.append(editor, fallback);
    row0.append(codeBlock);

    const { pane } = buildPane({ t0: row0 });
    const { input, status } = mountSearch({
      pane,
      turns,
      getTurnSearchIndex: () => compileSearchSegments([{ text: 'const beacon = 1;', gapBefore: true }]),
      getTurnSearchSignature: () => 't0',
    });
    await nextTick();

    typeInto(input(), 'beacon');
    press(input(), 'Enter');
    await nextTick();
    expect(status()).toBe('1/1 results');
    expect(fallback.contains(highlights.get('kimi-transcript-search')?.ranges[0]!.startContainer ?? null)).toBe(true);

    editor.removeAttribute('data-markstream-host-hidden');
    codeBlock.setAttribute('data-markstream-enhancement-state', 'ready');
    fallback.remove();
    await Promise.resolve();

    expect(frames.length).toBeGreaterThan(0);
    while (frames.length) frames.shift()!(0);
    expect(status()).toBe('1/1 results');
    expect(shadow.contains(highlights.get('kimi-transcript-search')?.ranges[0]!.startContainer ?? null)).toBe(true);
  });

  it('caches 0 once pending enhancement settles and stops resurrecting permanent false-positive turns', async () => {
    vi.useFakeTimers();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});

    const turns: ChatTurn[] = [
      { id: 't-pending', role: 'assistant', no: 1, text: 'unrelated code' },
      { id: 't-false', role: 'assistant', no: 2, text: 'phantom needle' },
      { id: 't-real', role: 'assistant', no: 3, text: 'real needle' },
    ];
    const rowPending = document.createElement('div');
    rowPending.setAttribute('data-row-key', 't-pending');
    const codeBlock = document.createElement('div');
    codeBlock.className = 'code-block-container';
    codeBlock.setAttribute('data-markstream-enhancement-state', 'pending');
    codeBlock.textContent = 'unrelated code';
    rowPending.append(codeBlock);

    const rowReal = makeRow('t-real', 'real needle');
    const { pane, list } = buildPane({ 't-pending': rowPending, 't-real': rowReal });
    const rowFalse = makeRow('t-false', 'actually no match in DOM');
    const revealTurn = vi.fn(async (id: string) => {
      if (id === 't-false' && !rowFalse.isConnected) list.insertBefore(rowFalse, rowReal);
      return id === 't-false' ? rowFalse : null;
    });
    const getTurnSearchIndex = vi.fn((turn: ChatTurn) =>
      compileSearchSegments([{ text: turn.text, gapBefore: true }]),
    );
    const { input, status } = mountSearch({
      pane,
      turns,
      revealTurn,
      getTurnSearchIndex,
      getTurnSearchSignature: (turn) => turn.id,
    });
    await nextTick();

    typeInto(input(), 'needle');
    press(input(), 'Enter');
    await nextTick();
    expect(status()).toBe('2/2 results');

    codeBlock.setAttribute('data-markstream-enhancement-state', 'ready');
    await Promise.resolve();
    while (frames.length) frames.shift()!(0);

    getTurnSearchIndex.mockClear();
    rowPending.remove();
    const extra = document.createElement('span');
    extra.textContent = 'noop';
    rowReal.append(extra);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(450);
    expect(getTurnSearchIndex.mock.calls.some(([turn]) => turn.id === 't-pending')).toBe(false);

    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await Promise.resolve();
    await nextTick();
    await Promise.resolve();
    expect(revealTurn).toHaveBeenCalledTimes(1);
    expect(status()).toBe('1/1 results');

    pane.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(150);

    rowFalse.remove();
    const bump = document.createElement('span');
    bump.textContent = 'settled';
    rowReal.append(bump);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(450);
    expect(status()).toBe('1/1 results');

    press(input(), 'Enter');
    await Promise.resolve();
    await nextTick();
    expect(revealTurn).toHaveBeenCalledTimes(1);
  });

  it('highlights newly mounted virtualized rows on non-scroll DOM mounts and pane resize without full runSearch', async () => {
    vi.useFakeTimers();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});

    const resizeCallbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb: ResizeObserverCallback) {
        resizeCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    });

    const turns: ChatTurn[] = [
      { id: 't0', role: 'assistant', no: 1, text: 'beacon zero' },
      { id: 't1', role: 'assistant', no: 2, text: 'beacon one' },
      { id: 't2', role: 'assistant', no: 3, text: 'beacon two' },
    ];
    const row0 = makeRow('t0', 'beacon zero');
    const { pane, list } = buildPane({ t0: row0 });
    const getTurnSearchIndex = vi.fn((turn: ChatTurn) =>
      compileSearchSegments([{ text: turn.text, gapBefore: true }]),
    );
    const { input, status } = mountSearch({
      pane,
      turns,
      getTurnSearchIndex,
      getTurnSearchSignature: (turn) => turn.id,
    });
    await nextTick();

    typeInto(input(), 'beacon');
    press(input(), 'Enter');
    await nextTick();
    expect(status()).toBe('1/3 results');
    expect(highlights.get('kimi-transcript-search')?.ranges).toHaveLength(1);

    getTurnSearchIndex.mockClear();
    const row1 = makeRow('t1', 'beacon one');
    list.append(row1);
    await Promise.resolve();
    expect(frames.length).toBeGreaterThan(0);
    while (frames.length) frames.shift()!(0);
    expect(getTurnSearchIndex).not.toHaveBeenCalled();
    expect(highlights.get('kimi-transcript-search')?.ranges).toHaveLength(2);

    const row2 = makeRow('t2', 'beacon two');
    list.append(row2);
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver);
    expect(getTurnSearchIndex).not.toHaveBeenCalled();
    expect(highlights.get('kimi-transcript-search')?.ranges).toHaveLength(3);
  });
});
