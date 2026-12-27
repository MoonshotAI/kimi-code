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
  reveal?: (range: Range, opts?: { smooth?: boolean }) => void;
  revealTurn?: (id: string) => Promise<HTMLElement | null>;
  releaseTurn?: () => void;
  getTurnSearchIndex?: (turn: ChatTurn, index: number) => ReturnType<typeof compileSearchSegments>;
  getTurnSearchSignature?: (turn: ChatTurn, index: number) => string | null;
}) {
  const host = document.createElement('div');
  document.body.append(host);
  const turnsRef = ref(options.turns);
  const i18n = createKimiI18n({ locale: 'en' });
  const app = createApp({
    setup() {
      return () =>
        h(TranscriptSearch, {
          pane: options.pane,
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
  return { host, input, status, turnsRef };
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
});
