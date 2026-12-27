// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/renderer/markdown', () => import('./helpers/plainMarkdown'));

import { collectMatchRanges, isApplePlatform, TRANSCRIPT_SEARCH_DEBOUNCE_MS } from '../../../src/renderer/core/lib';
import { openDialogCount } from '../../../src/renderer/ui';
import { useTurnFolding } from '../../../src/renderer/client/composables';
import { useSessionSelection } from '../../../src/renderer/client/composables/useSessionSelection';
import { cleanup, msg, nextMillisecond, press, screen, settle, typeInto } from './helpers/dom';
import { addSession, eventually, exchange, openConversation, reply, restoreLayout, stackMessages, stubBrowser, type ConversationRig, userMessage, watchSizes } from './helpers/conversationRig';

const SEARCH_DEBOUNCE_MS = TRANSCRIPT_SEARCH_DEBOUNCE_MS;

class FakeHighlight {
  readonly ranges: Range[] = [];
  add(range: Range): void {
    this.ranges.push(range);
  }
}

const highlights = new Map<string, FakeHighlight>();

const portTalk = [
  exchange(0, 'Which port does the server use?', 'The Port is 8080.'),
  exchange(1, 'Thanks', 'You are welcome.'),
  exchange(2, 'Move it away from that port', 'Done, it uses 9090 now.'),
];

const highlighted = (name: string): string[] =>
  (highlights.get(name)?.ranges ?? []).map((range) => `${range.toString()} in ${range.startContainer.textContent}`);
const allMatches = (): string[] => highlighted('kimi-transcript-search');
const currentMatch = (): string | undefined => highlighted('kimi-transcript-search-current')[0];

const framedMessages = (): number[] =>
  [...document.querySelectorAll<HTMLElement>('.tsearch-ring')].map((frame) => Math.floor(Number.parseFloat(frame.style.top) / 1000));

const searchBox = (): HTMLInputElement => {
  const input = document.querySelector<HTMLInputElement>(`input[placeholder="${msg('conversation.search.placeholder')}"]`);
  if (input === null) throw new Error('The search box is not open');
  return input;
};
const resultCount = (): string => screen.getByRole('search').querySelector('[role="status"]:not([aria-label])')?.textContent ?? '';
const step = (key: 'previous' | 'next'): HTMLButtonElement =>
  screen.getByRole('button', { name: msg(`conversation.search.${key}`) }) as HTMLButtonElement;

const isSearching = (): boolean => screen.queryAllByLabel(msg('conversation.search.searching')).length > 0;
const canStep = (): boolean => step('next').closest('[inert="true"]') === null && !step('next').disabled;

function pressFind(target: EventTarget = document.body): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'f',
    code: 'KeyF',
    bubbles: true,
    cancelable: true,
    ...(isApplePlatform() ? { metaKey: true } : { ctrlKey: true }),
  });
  target.dispatchEvent(event);
  return event;
}

async function searchFor(text: string): Promise<void> {
  typeInto(searchBox(), text);
  press(searchBox(), 'Enter');
  await settle();
}

async function openSearch(options: Parameters<typeof openConversation>[0] = { turns: portTalk }) {
  const rig: ConversationRig = await openConversation(options);
  const layout = stackMessages(rig.host);
  layout.scrollTo(0);
  await settle();
  pressFind();
  await settle();
  await nextMillisecond();
  return { rig, layout };
}

beforeEach(() => {
  stubBrowser();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(prefers-reduced-motion: reduce)',
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  highlights.clear();
  vi.stubGlobal('CSS', { highlights });
  vi.stubGlobal('Highlight', FakeHighlight);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  restoreLayout();
});

describe('searching in the open conversation', () => {
  it('steps through the matches in both directions, wraps around and scrolls to each one', async () => {
    const { layout } = await openSearch();
    expect(document.activeElement).toBe(searchBox());

    await searchFor('port');
    expect(resultCount()).toBe('1/3 results');
    expect(allMatches()).toEqual([
      'port in Which port does the server use?',
      'Port in The Port is 8080.',
      'port in Move it away from that port',
    ]);
    expect(currentMatch()).toBe('port in Which port does the server use?');
    expect(framedMessages()).toEqual([0]);
    expect(canStep()).toBe(true);

    step('next').click();
    await settle();
    expect(resultCount()).toBe('2/3 results');
    expect(currentMatch()).toBe('Port in The Port is 8080.');
    expect(framedMessages()).toEqual([1]);
    expect(layout.messageInView()).toContain('The Port is 8080.');
    expect(layout.pane.scrollTop).toBe(1210);

    expect(press(searchBox(), 't').defaultPrevented).toBe(false);
    await settle();
    expect(resultCount()).toBe('2/3 results');
    press(searchBox(), 'Enter');
    await settle();
    expect(resultCount()).toBe('3/3 results');
    expect(layout.messageInView()).toContain('Move it away from that port');

    step('next').click();
    await settle();
    expect(resultCount()).toBe('1/3 results');
    expect(layout.messageInView()).toContain('Which port does the server use?');

    searchBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await settle();
    expect(resultCount()).toBe('3/3 results');
    step('previous').click();
    await settle();
    expect(resultCount()).toBe('2/3 results');
    expect(currentMatch()).toBe('Port in The Port is 8080.');
  });

  it('starts at the first match on screen, and at the one before it with Shift+Enter', async () => {
    const { layout } = await openSearch();
    layout.scrollTo(4);

    await searchFor('port');
    expect(resultCount()).toBe('3/3 results');
    expect(currentMatch()).toBe('port in Move it away from that port');

    layout.scrollTo(4);
    typeInto(searchBox(), 'por');
    searchBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await settle();
    expect(resultCount()).toBe('2/3 results');
    expect(currentMatch()).toBe('Por in The Port is 8080.');
    expect(layout.messageInView()).toContain('The Port is 8080.');
  });

  it('searches by itself once typing pauses and says it is searching until then', async () => {
    await openSearch();
    vi.useFakeTimers();
    typeInto(searchBox(), 'por');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 1);
    typeInto(searchBox(), 'port');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS - 1);
    expect(screen.getByLabel(msg('conversation.search.searching'))).not.toBeNull();
    expect(canStep()).toBe(false);
    expect(allMatches()).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    expect(screen.queryAllByLabel(msg('conversation.search.searching'))).toEqual([]);
    expect(resultCount()).toBe('1/3 results');

    typeInto(searchBox(), 'ports');
    await settle();
    expect(isSearching()).toBe(true);
    typeInto(searchBox(), '');
    await settle();
    expect(isSearching()).toBe(false);
    expect(allMatches()).toEqual([]);
    expect(framedMessages()).toEqual([]);
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    expect(isSearching()).toBe(false);
  });

  it('keeps waiting for the user to finish typing while a reply is being written', async () => {
    const { rig, layout } = await openSearch();
    await searchFor('port');
    vi.useFakeTimers();
    rig.startTurn(3, [userMessage('u3', 'And the metrics?'), { ...reply('a3', 'They are'), status: 'running', outcome: undefined }]);
    await vi.advanceTimersByTimeAsync(20);
    const write = (delta: string) => rig.frame({ type: 'item.delta', turn_id: 't3', item_id: 'a3', field: 'text', delta });

    write(' on 9100.');
    await vi.advanceTimersByTimeAsync(20);
    typeInto(searchBox(), '9100');
    await vi.advanceTimersByTimeAsync(Math.floor(SEARCH_DEBOUNCE_MS / 2));
    expect(isSearching()).toBe(true);
    expect(currentMatch()).toBe('port in Which port does the server use?');

    vi.setSystemTime(Date.now() + 5000);
    write(' Not on 9090.');
    await vi.advanceTimersByTimeAsync(50);
    expect(isSearching()).toBe(true);
    expect(allMatches()).toHaveLength(3);

    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    expect(isSearching()).toBe(false);
    expect(resultCount()).toBe('1/1 results');
    expect(layout.messageInView()).toContain('They are on 9100. Not on 9090.');
  });

  it('forgets a search that was still waiting when the user closes it', async () => {
    const { rig, layout } = await openSearch();
    vi.useFakeTimers();
    typeInto(searchBox(), '9090');
    press(searchBox(), 'Escape');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    expect(allMatches()).toEqual([]);
    expect(layout.messageInView()).toContain('Which port does the server use?');

    pressFind();
    await vi.advanceTimersByTimeAsync(20);
    await searchFor('port');
    expect(allMatches()).not.toEqual([]);
    rig.startTurn(3, [userMessage('u3', 'Which other port?'), { ...reply('a3', 'None'), status: 'running', outcome: undefined }]);
    await vi.advanceTimersByTimeAsync(20);
    rig.frame({ type: 'item.delta', turn_id: 't3', item_id: 'a3', field: 'text', delta: ', only that port.' });
    await vi.advanceTimersByTimeAsync(20);
    press(searchBox(), 'Escape');
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS);
    expect(allMatches()).toEqual([]);
    expect(currentMatch()).toBeUndefined();
  });

  it('keeps the frame on the match while the messages around it change size', async () => {
    const resize = watchSizes();
    const { rig, layout } = await openSearch();
    resize(layout.pane);
    await settle();
    expect(framedMessages()).toEqual([]);

    await searchFor('8080');
    expect(framedMessages()).toEqual([1]);
    vi.useFakeTimers();
    layout.growAbove(2000);
    layout.pane.dispatchEvent(new Event('scroll'));
    await vi.advanceTimersByTimeAsync(150);
    expect(framedMessages()).toEqual([3]);

    for (const [index, target] of [layout.pane, rig.host.querySelector('.content-wrap')!].entries()) {
      layout.growAbove(1000);
      resize(target);
      await settle();
      expect(framedMessages()).toEqual([4 + index]);
    }
  });

  it('finds text in a message that is still waiting to be sent, and leaves out what is folded away', async () => {
    const { rig, layout } = await openSearch();
    rig.queue([{ promptId: 'p1', content: [{ type: 'text', text: 'Then restart the server' }], createdAt: '2026-01-01T00:00:00.000Z' }]);
    await settle();
    await searchFor('restart');
    expect(resultCount()).toBe('1/1 results');
    expect(currentMatch()).toBe('restart in Then restart the server');
    expect(framedMessages()).toHaveLength(1);

    rig.host.querySelector<HTMLElement>('[data-row-key="u0"] [data-turn-id]')!.style.display = 'none';
    layout.scrollTo(0);
    await searchFor('server');
    expect(allMatches()).toEqual(['server in Then restart the server']);
  });

  it('still counts, frames and goes to each match in a browser that cannot colour them', async () => {
    vi.stubGlobal('CSS', {});
    vi.stubGlobal('Highlight', undefined);
    const { layout } = await openSearch();
    await searchFor('8080');
    expect(resultCount()).toBe('1/1 results');
    expect(framedMessages()).toEqual([1]);
    expect(layout.messageInView()).toContain('The Port is 8080.');
    await searchFor('kubernetes');
    expect(resultCount()).toBe('No results');
    expect(framedMessages()).toEqual([]);
  });

  it('reports how many matches a search found in ranges, and never the words', async () => {
    const track = vi.fn();
    vi.stubGlobal('kimiDesktop', { track });
    const words = { aa: 10, bb: 11, cc: 50, dd: 51 };
    await openSearch({ turns: [exchange(0, 'Count', Object.entries(words).map(([word, times]) => `${word} `.repeat(times)).join('').trim())] });
    for (const word of ['none', ...Object.keys(words)]) await searchFor(word);
    step('next').click();
    typeInto(searchBox(), '');
    await settle();

    const searches = track.mock.calls.filter(([event]) => String(event).startsWith('search_'));
    expect(searches).toEqual([
      ['search_opened', {}],
      ...['0', '1-10', '11-50', '11-50', '50+'].map((bucket) => ['search_executed', { scope: 'current_session', result_count_bucket: bucket }]),
    ]);
    expect(JSON.stringify(track.mock.calls)).not.toMatch(/none|aa|bb|cc|dd/);
  });

  it('reports no results, offers nothing to step to and clears the marks with the query', async () => {
    const { layout } = await openSearch();
    await searchFor('port');
    layout.scrollTo(4);
    await searchFor('kubernetes');

    expect(resultCount()).toBe('No results');
    expect([step('previous').disabled, step('next').disabled]).toEqual([true, true]);
    expect(allMatches()).toEqual([]);
    expect(currentMatch()).toBeUndefined();
    expect(framedMessages()).toEqual([]);
    press(searchBox(), 'Enter');
    await settle();
    expect(layout.messageInView()).toContain('Move it away from that port');

    await searchFor('9090');
    expect(resultCount()).toBe('1/1 results');
    expect(step('next').disabled).toBe(false);
    typeInto(searchBox(), '  ');
    await settle();
    press(searchBox(), 'Enter');
    await settle();
    expect(allMatches()).toEqual([]);
    expect(currentMatch()).toBeUndefined();
    expect(framedMessages()).toEqual([]);
  });

  it('closes with Escape or the close button, removes the marks and gives the focus back', async () => {
    const { rig } = await openSearch();
    await searchFor('port');
    const conversation = vi.fn();
    document.addEventListener('keydown', conversation);
    expect(press(searchBox(), 'Escape').defaultPrevented).toBe(true);
    document.removeEventListener('keydown', conversation);
    await settle();
    expect(conversation).not.toHaveBeenCalled();
    expect(screen.queryByRole('search')).toBeNull();
    expect(allMatches()).toEqual([]);

    const trigger = screen.getByRole('button', { name: msg('header.options') });
    trigger.focus();
    pressFind(trigger);
    await settle();
    expect(document.activeElement).toBe(searchBox());
    await searchFor('9090');
    expect(allMatches()).toHaveLength(1);

    rig.host.querySelector<HTMLElement>('.chat')!.focus();
    expect(pressFind().defaultPrevented).toBe(true);
    await settle();
    expect(document.activeElement).toBe(searchBox());
    expect(searchBox().value.slice(searchBox().selectionStart!, searchBox().selectionEnd!)).toBe('9090');

    screen.getByRole('button', { name: msg('conversation.search.close') }).click();
    await settle();
    expect(screen.queryByRole('search')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(currentMatch()).toBeUndefined();
  });

  it('does not take keys that belong to an input method', async () => {
    await openSearch();
    typeInto(searchBox(), 'port');
    const compose = (key: string) =>
      searchBox().dispatchEvent(new KeyboardEvent('keydown', { key, isComposing: true, bubbles: true, cancelable: true }));
    compose('Enter');
    compose('Escape');
    await settle();
    expect(allMatches()).toEqual([]);
    expect(searchBox().value).toBe('port');
  });

  it('adds matches from a reply that arrives while searching and stays on the current one', async () => {
    const { rig } = await openSearch();
    await searchFor('port');
    step('next').click();
    await settle();
    expect(resultCount()).toBe('2/3 results');

    rig.startTurn(3, [userMessage('u3', 'What else listens?'), { ...reply('a3', 'The metrics port 9100.'), status: 'running', outcome: undefined }]);
    await eventually(() => expect(resultCount()).toBe('2/4 results'));
    expect(currentMatch()).toBe('Port in The Port is 8080.');
    expect(allMatches().at(-1)).toBe('port in The metrics port 9100.');

    vi.useFakeTimers();
    rig.frame({ type: 'item.delta', turn_id: 't3', item_id: 'a3', field: 'text', delta: ' Another port is 9200.' });
    await vi.advanceTimersByTimeAsync(600);
    expect(resultCount()).toBe('2/5 results');
    expect(currentMatch()).toBe('Port in The Port is 8080.');

    for (let update = 0; update < 7; update += 1) {
      rig.frame({ type: 'item.delta', turn_id: 't3', item_id: 'a3', field: 'text', delta: ' port' });
      await vi.advanceTimersByTimeAsync(250);
    }
    expect(allMatches().length).toBeGreaterThan(5);
    const unmountedMatches = rig.host.querySelector('[data-row-key="u2"]') ? 0 : 1;
    expect(resultCount()).toBe(`2/${allMatches().length + unmountedMatches} results`);
  });

  it('stays on the current match when earlier messages with more matches come in above it', async () => {
    const getAgentTurns = vi.fn(async () => ({ turns: [exchange(0, 'Is the port free?', 'Every port is, this port too.')], has_more: false }));
    await openSearch({ turns: [exchange(1, 'Which port?', 'The port is 8080, the metrics port 9100.')], hasMore: true, api: { getAgentTurns } });
    await searchFor('port');
    step('previous').click();
    await settle();
    expect(resultCount()).toBe('3/3 results');
    expect(framedMessages()).toEqual([1]);

    screen.getByRole('button', { name: msg('conversation.loadOlder') }).click();
    await eventually(() => expect(resultCount()).toBe('6/6 results'));
    expect(framedMessages()).toEqual([3]);
  });

  it('opens a long collapsed message when the match is inside it', async () => {
    const measured = new Map<Element, () => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: (entries: Array<{ target: Element; contentRect: DOMRect }>) => void) {}
      observe(target: Element): void {
        measured.set(target, () => this.callback([{ target, contentRect: new DOMRect(0, 0, 100, 100) }]));
      }
      unobserve(): void {}
      disconnect(): void {}
    });
    const long = Array.from({ length: 40 }, (_, line) => `line ${line} of the log`).join('\n');
    const rig = await openConversation({ turns: [exchange(0, long, 'A long log.'), exchange(1, 'Thanks', 'You are welcome.')] });
    const layout = stackMessages(rig.host);
    const text = rig.host.querySelector<HTMLElement>('[data-turn-id="u0"] .u-text')!;
    text.style.lineHeight = '20px';
    Object.defineProperty(text, 'scrollHeight', { configurable: true, value: 800 });
    measured.get(text)!();
    await settle();
    const more = screen.getByRole('button', { name: msg('conversation.userMessage.expand') });
    expect(more.getAttribute('aria-expanded')).toBe('false');

    pressFind();
    await settle();
    await searchFor('a long log');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    layout.scrollTo(2);
    await searchFor('line 39');
    expect(screen.getByRole('button', { name: msg('conversation.userMessage.collapse') }).getAttribute('aria-expanded')).toBe('true');
    expect(layout.messageInView()).toContain('line 39');
  });

  it('scrolls a wide or tall block inside a message to the match as well', async () => {
    const { rig } = await openSearch();
    const block = rig.host.querySelector<HTMLElement>('[data-row-key="a0"] [data-turn-id]')!;
    Object.assign(block.style, { overflowX: 'auto', overflowY: 'auto' });
    for (const side of ['Width', 'Height']) {
      Object.defineProperty(block, `client${side}`, { configurable: true, value: 100 });
      Object.defineProperty(block, `scroll${side}`, { configurable: true, value: 2000 });
    }
    await searchFor('8080');
    expect([block.scrollLeft, block.scrollTop]).toEqual([350, 460]);
  });

  it('closes when the user moves on to an empty conversation, where there is nothing to search', async () => {
    await openSearch();
    await searchFor('port');
    await useSessionSelection().selectSession(addSession([]));
    await eventually(() => expect(screen.queryByRole('search')).toBeNull());

    expect(pressFind().defaultPrevented).toBe(false);
    await settle();
    expect(screen.queryByRole('search')).toBeNull();
  });

  it('leaves the shortcut alone while a dialog is open', async () => {
    await openConversation({ turns: portTalk });
    openDialogCount.value += 1;
    expect(pressFind().defaultPrevented).toBe(false);
    await settle();
    expect(screen.queryByRole('search')).toBeNull();

    openDialogCount.value -= 1;
    pressFind();
    await settle();
    expect(document.activeElement).toBe(searchBox());
  });

  it('keeps virtualization active on long conversations and jumps cleanly to unmounted matches', async () => {
    const longTurns = Array.from({ length: 30 }, (_, index) => {
      if (index === 0) return exchange(index, 'Beacon at the very start.', 'Another beacon in reply zero.');
      if (index === 14) return exchange(index, 'Midway beacon check.', 'All clear.');
      if (index === 29) return exchange(index, 'Final turn.', 'Closing beacon here.');
      return exchange(index, `Question ${index}`, `Answer ${index}`);
    });
    const { rig, layout } = await openSearch({ turns: longTurns });

    layout.scrollTo(59);
    await settle();
    const mountedRows = () => rig.host.querySelectorAll('[role="listitem"][data-row-key]').length;
    expect(mountedRows()).toBeLessThan(20);

    await searchFor('beacon');
    expect(mountedRows()).toBeLessThan(20);
    expect(resultCount()).toBe('4/4 results');
    expect(currentMatch()).toBe('beacon in Closing beacon here.');

    press(searchBox(), 'Enter');
    await eventually(() => expect(currentMatch()).toBe('Beacon in Beacon at the very start.'));
    expect(resultCount()).toBe('1/4 results');
    expect(layout.messageInView()).toContain('Beacon at the very start.');
    expect(mountedRows()).toBeLessThan(20);

    press(searchBox(), 'Enter');
    press(searchBox(), 'Enter');
    await eventually(() => expect(currentMatch()).toBe('beacon in Midway beacon check.'));
    expect(resultCount()).toBe('3/4 results');
    expect(layout.messageInView()).toContain('Midway beacon check.');
    expect(mountedRows()).toBeLessThan(20);

    searchBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
    await eventually(() => expect(currentMatch()).toBe('beacon in Another beacon in reply zero.'));
    expect(resultCount()).toBe('2/4 results');

    const otherId = addSession([exchange(0, 'Other session beacon.', 'Done.')]);
    await useSessionSelection().selectSession(otherId);
    await eventually(() => expect(resultCount()).toBe('1/1 results'));
    expect(currentMatch()).toBe('beacon in Other session beacon.');

    press(searchBox(), 'Escape');
    await settle();
    expect(screen.queryByRole('search')).toBeNull();
    expect(allMatches()).toEqual([]);
  });

  it('restores focus to an originating turn control on Escape after jumping to a distant unmounted match', async () => {
    const longTurns = Array.from({ length: 30 }, (_, index) => {
      if (index === 0) return exchange(index, 'Origin target far above.', 'First reply.');
      if (index === 29) {
        const longText = Array.from({ length: 20 }, (_, line) => `tail line ${line}`).join('\n');
        return exchange(index, longText, 'Tail reply.');
      }
      return exchange(index, `Question ${index}`, `Answer ${index}`);
    });
    const rig = await openConversation({ turns: longTurns });
    const layout = stackMessages(rig.host);
    layout.scrollTo(58);
    await settle();

    const originRow = rig.host.querySelector<HTMLElement>('[data-row-key="u29"]');
    expect(originRow).not.toBeNull();
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.textContent = 'Focus origin';
    originRow!.append(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    pressFind(trigger);
    await settle();
    expect(document.activeElement).toBe(searchBox());

    await searchFor('Origin target far above');
    await eventually(() => expect(currentMatch()).toBe('Origin target far above in Origin target far above.'));
    expect(trigger.isConnected).toBe(true);

    press(searchBox(), 'Escape');
    await settle();
    expect(screen.queryByRole('search')).toBeNull();
    expect(trigger.isConnected).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it('invalidates cached DOM counts for unmounted turns when folding settings change', async () => {
    const { turnFolding, setTurnFolding } = useTurnFolding();
    const previousFolding = turnFolding.value;
    setTurnFolding(true);
    try {
      const longTurns = Array.from({ length: 20 }, (_, index) => {
        if (index === 0) {
          return {
            ...exchange(0, 'Ask zero', 'Final visible zero.'),
            items: [
              userMessage('u0', 'Ask zero'),
              {
                type: 'assistant_message' as const,
                item_id: 'a0-mid',
                status: 'ended' as const,
                outcome: 'completed' as const,
                created_at: '2026-01-01T00:00:00.000Z',
                text: 'Hidden folded lantern.',
              },
              {
                type: 'tool_call' as const,
                item_id: 'tc0',
                status: 'ended' as const,
                outcome: 'completed' as const,
                created_at: '2026-01-01T00:00:00.000Z',
                started_at: '2026-01-01T00:00:00.000Z',
                name: 'Read',
                input: { path: 'a.ts' },
                output: 'ok',
              },
              reply('a0', 'Final visible lantern.'),
            ],
          };
        }
        return exchange(index, `Q${index}`, `A${index}`);
      });
      const { layout } = await openSearch({ turns: longTurns });
      layout.scrollTo(0);
      await settle();
      await searchFor('lantern');
      expect(resultCount()).toBe('1/1 results');

      layout.scrollTo(39);
      await settle();
      setTurnFolding(false);
      await settle();
      await searchFor('lantern');
      expect(resultCount()).toBe('1/2 results');
    } finally {
      setTurnFolding(previousFolding);
    }
  });
});

describe('what counts as a match', () => {
  const found = (html: string, query: string): string[] => {
    const root = document.createElement('div');
    root.innerHTML = html;
    document.body.append(root);
    const texts = collectMatchRanges(root, query).ranges.map((range) => range.toString());
    root.remove();
    return texts;
  };

  it.each([
    { name: 'words split by formatting', html: '<p>the ser<b style="display: inline">ver po</b>rt</p>', query: 'server port', matches: ['server port'] },
    { name: 'words in two paragraphs', html: '<p>server</p><p>port</p>', query: 'server port', matches: [] },
    { name: 'words glued across paragraphs', html: '<p>server</p><p>port</p>', query: 'serverport', matches: [] },
    { name: 'words on both sides of a line break', html: '<p>server<br>port</p>', query: 'serverport', matches: [] },
    { name: 'words split by formatting after a line break', html: '<p>one<br>the server <b style="display: inline">po</b>rt</p>', query: 'server port', matches: ['server port'] },
    { name: 'words with a wrapped source line between them', html: '<p>server\n   port</p>', query: 'server port', matches: ['server\n   port'] },
    { name: 'spaces on both sides of formatting', html: '<p>server <b style="display: inline"> port</b></p>', query: 'server port', matches: ['server  port'] },
    { name: 'any amount of space in the query', html: '<p>server port</p>', query: 'server   port', matches: ['server port'] },
    { name: 'exact spaces in code', html: '<pre style="white-space: pre">a  b</pre>', query: 'a b', matches: ['a  b'] },
    { name: 'characters with a meaning in patterns', html: '<p>run a.b (now) and axb</p>', query: 'a.b (', matches: ['a.b ('] },
    { name: 'another case and another spelling of a letter', html: '<p>STRASSE and Straße</p>', query: 'straße', matches: ['STRASSE', 'Straße'] },
    { name: 'text the page does not show', html: '<style>port</style><div inert>port</div><p>port</p>', query: 'port', matches: ['port'] },
    { name: 'virtualized history navigation buttons are ignored', html: '<button class="history-navigation">Previous item</button><p>Previous item</p>', query: 'Previous item', matches: ['Previous item'] },
    { name: 'hidden enhanced code host is ignored while fallback is visible', html: '<div data-markstream-host-hidden="true"><p>token</p></div><pre>token</pre>', query: 'token', matches: ['token'] },
  ])('$name', ({ html, query, matches }) => {
    stubBrowser();
    expect(found(html, query)).toEqual(matches);
  });

  it('finds matches inside open shadow roots without double-counting unslotted light DOM fallback', () => {
    stubBrowser();
    const root = document.createElement('div');
    const host = document.createElement('diffs-container');
    const lightFallback = document.createElement('pre');
    lightFallback.textContent = 'const lantern = 42;';
    host.append(lightFallback);
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = '.lantern { color: red; }';
    const pre = document.createElement('pre');
    pre.style.whiteSpace = 'pre';
    pre.textContent = 'const lantern = 42;';
    shadow.append(style, pre);
    root.append(host);
    document.body.append(root);
    const texts = collectMatchRanges(root, 'lantern').ranges.map((range) => range.toString());
    root.remove();
    expect(texts).toEqual(['lantern']);
  });

  it('skips sibling pre.code-pre-fallback once diffs-container is visible, while still scanning fallback when hidden', () => {
    stubBrowser();
    const root = document.createElement('div');
    const container = document.createElement('div');
    container.className = 'code-block-container';
    const editor = document.createElement('div');
    editor.className = 'code-editor-container';
    const diffs = document.createElement('diffs-container');
    const shadow = diffs.attachShadow({ mode: 'open' });
    const pre = document.createElement('pre');
    pre.style.whiteSpace = 'pre';
    pre.textContent = 'const lantern = 42;';
    shadow.append(pre);
    editor.append(diffs);
    const fallback = document.createElement('pre');
    fallback.className = 'code-pre-fallback';
    fallback.style.whiteSpace = 'pre';
    fallback.textContent = 'const lantern = 42;';
    container.append(editor, fallback);
    root.append(container);
    document.body.append(root);

    const visibleRanges = collectMatchRanges(root, 'lantern').ranges;
    expect(visibleRanges.map((range) => range.toString())).toEqual(['lantern']);
    expect(shadow.contains(visibleRanges[0]!.startContainer)).toBe(true);

    editor.setAttribute('data-markstream-host-hidden', 'true');
    const hiddenAttrRanges = collectMatchRanges(root, 'lantern').ranges;
    expect(hiddenAttrRanges.map((range) => range.toString())).toEqual(['lantern']);
    expect(fallback.contains(hiddenAttrRanges[0]!.startContainer)).toBe(true);

    editor.removeAttribute('data-markstream-host-hidden');
    editor.style.visibility = 'hidden';
    const hiddenStyleRanges = collectMatchRanges(root, 'lantern').ranges;
    expect(hiddenStyleRanges.map((range) => range.toString())).toEqual(['lantern']);
    expect(fallback.contains(hiddenStyleRanges[0]!.startContainer)).toBe(true);

    editor.style.visibility = '';
    container.setAttribute('data-markstream-enhancement-state', 'pending');
    const pendingStateRanges = collectMatchRanges(root, 'lantern').ranges;
    expect(pendingStateRanges.map((range) => range.toString())).toEqual(['lantern']);
    expect(fallback.contains(pendingStateRanges[0]!.startContainer)).toBe(true);

    container.setAttribute('data-markstream-enhancement-state', 'ready');
    const styleOnly = document.createElement('style');
    styleOnly.textContent = 'pre { color: inherit; }';
    shadow.replaceChildren(styleOnly);
    const styleOnlyRanges = collectMatchRanges(root, 'lantern').ranges;
    expect(styleOnlyRanges.map((range) => range.toString())).toEqual(['lantern']);
    expect(fallback.contains(styleOnlyRanges[0]!.startContainer)).toBe(true);

    const emptyPre = document.createElement('pre');
    shadow.replaceChildren(styleOnly, emptyPre);
    const emptyPreRanges = collectMatchRanges(root, 'lantern').ranges;
    expect(emptyPreRanges.map((range) => range.toString())).toEqual(['lantern']);
    expect(fallback.contains(emptyPreRanges[0]!.startContainer)).toBe(true);
    root.remove();
  });

  it.each([
    { count: 1000, truncated: false },
    { count: 1001, truncated: true },
  ])('stops at 1000 of $count', ({ count, truncated }) => {
    const root = document.createElement('p');
    root.textContent = 'zz '.repeat(count);
    document.body.append(root);
    const result = collectMatchRanges(root, 'zz');
    root.remove();
    expect(result.ranges).toHaveLength(1000);
    expect(result.truncated).toBe(truncated);
  });

  it('says that there are more when it stopped counting', async () => {
    await openSearch({ turns: [exchange(0, 'Count', 'zz '.repeat(1001).trim())] });
    await searchFor('zz');
    expect(resultCount()).toBe('1/1000+ results');
  });
});
