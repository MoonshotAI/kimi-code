// @vitest-environment jsdom
import { FitAddon } from '@xterm/addon-fit';
import type { Terminal } from '@xterm/xterm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';
import type { NativeTerminalBridge } from '../../src/shared/terminal-activity';
import type { SelectionActionPayload } from '../../src/renderer/client/lib';
import { useFontPrefs } from '../../src/renderer/core/composables';
import { cleanup, render, screen, settle } from './features/helpers/dom';

const desk = vi.hoisted(() => ({ store: null as unknown, mac: false, terminals: new Map<string, unknown>() }));

vi.mock('../../src/renderer/composables/terminalInstances', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/renderer/composables/terminalInstances')>();
  return {
    ...original,
    registerTerminalInstance: (...registration: Parameters<typeof original.registerTerminalInstance>) => {
      desk.terminals.set(registration[0], registration[1].term);
      original.registerTerminalInstance(...registration);
    },
  };
});

vi.mock('../../src/renderer/composables/useNativeTerminal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/renderer/composables/useNativeTerminal')>()),
  useNativeTerminal: () => desk.store,
}));

vi.mock('../../src/renderer/core/lib', async (importOriginal) =>
  Object.defineProperty({ ...(await importOriginal<object>()) }, 'isMacosDesktop', { get: () => desk.mac, enumerable: true }));

import PanelTermTab from '../../src/renderer/components/terminal/PanelTermTab.vue';
import TerminalView from '../../src/renderer/components/terminal/TerminalView.vue';
import { createNativeTerminalStore, type NativeTerminalStore } from '../../src/renderer/composables/useNativeTerminal';

const KEY_CODES: Record<string, number> = { '`': 192, 'Enter': 13, 'Tab': 9, 'b': 66, 'c': 67, 'k': 75 };
const CODES: Record<string, string> = { '`': 'Backquote', 'Enter': 'Enter', 'Tab': 'Tab' };

function shells() {
  let output: (id: string, data: string) => void = () => {};
  let exit: (id: string, code: number | null) => void = () => {};
  let count = 0;
  const bridge = {
    createNativeTerminal: vi.fn<NativeTerminalBridge['createNativeTerminal']>(async () => {
      count += 1;
      return { id: `pty-${count}`, shell: 'zsh', cwd: '/repo' };
    }),
    closeNativeTerminal: vi.fn(),
    nativeTerminalInput: vi.fn<(id: string, data: string) => void>(),
    nativeTerminalResize: vi.fn<(id: string, cols: number, rows: number) => void>(),
    onNativeTerminalOutput: (listener: typeof output) => {
      output = listener;
      return () => {};
    },
    onNativeTerminalExit: (listener: typeof exit) => {
      exit = listener;
      return () => {};
    },
  } satisfies NativeTerminalBridge;
  return {
    bridge,
    store: createNativeTerminalStore(bridge),
    print: (id: string, data: string) => output(id, data),
    end: (id: string, code: number | null) => exit(id, code),
  };
}

let work: ReturnType<typeof shells>;
let store: NativeTerminalStore;
let quoted: SelectionActionPayload[];
let copied: ReturnType<typeof vi.fn<(text: string) => Promise<boolean>>>;
let menuFocus: ReturnType<typeof vi.fn<(focused: boolean) => void>>;
let resized: () => void;

const Shells = defineComponent(() => () => [
  h('div', { class: 'panel-tab-bar' }, h('button', 'Files tab')),
  h('input', { 'aria-label': 'Message' }),
  ...['pty-1'].filter(id => store.panelTabOf(id) !== undefined).map(id => h('section', { 'key': `side-${id}`, 'aria-label': 'Side panel' }, h(PanelTermTab, {
    ptyId: id,
    error: null,
    active: true,
    onQuoteAction: (payload: SelectionActionPayload) => quoted.push(payload),
  }))),
  ...store.tabs.value.map(tab => h(TerminalView, {
    key: tab.id,
    tabId: tab.id,
    active: tab.id === store.activeTabId.value,
    onQuoteAction: (payload: SelectionActionPayload) => quoted.push(payload),
  })),
]);

const terminal = (id = 'pty-1') => desk.terminals.get(id) as Terminal;
const inputOf = (term: Terminal) => term.textarea!;
const lines = (term: Terminal) => {
  const { active } = term.buffer;
  return Array.from({ length: active.length }, (_, index) => active.getLine(index)!.translateToString(true)).filter(line => line !== '');
};
const shows = (term: Terminal, ...expected: string[]) => vi.waitFor(() => expect(lines(term)).toEqual(expected));
const sent = () => work.bridge.nativeTerminalInput.mock.calls;

function hit(term: Terminal, key: string, modifiers: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key,
    code: CODES[key] ?? `Key${key.toUpperCase()}`,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  Object.defineProperty(event, 'keyCode', { value: KEY_CODES[key] });
  inputOf(term).dispatchEvent(event);
  return event;
}

function type(term: Terminal, text: string): void {
  for (const letter of text) {
    const event = new KeyboardEvent('keypress', { key: letter, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'charCode', { value: letter.charCodeAt(0) });
    inputOf(term).dispatchEvent(event);
  }
}

async function mount(count = 1): Promise<void> {
  render(Shells);
  await vi.waitFor(() => expect(desk.terminals.size).toBe(count));
  await settle();
}

async function sendToSidePanel(): Promise<void> {
  store.moveTabToPanel('pty-1');
  await settle();
  await new Promise(resolve => requestAnimationFrame(resolve));
}

async function openTabs(count = 1): Promise<void> {
  store.openPanel('/repo');
  await vi.waitFor(() => expect(store.tabs.value).toHaveLength(1));
  await settle();
  for (let index = 1; index < count; index += 1) await store.newTab('/repo');
  expect(store.tabs.value).toHaveLength(count);
}

async function pointer(target: EventTarget, name: string, init: MouseEventInit = {}): Promise<void> {
  target.dispatchEvent(new MouseEvent(name, { bubbles: true, button: 0, clientX: 40, clientY: 60, ...init }));
  await settle();
}

function giveRoom(): void {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
}

const quoteMenu = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent?.trim() === 'Add to chat');
const messageBox = () => document.querySelector<HTMLElement>('[aria-label="Message"]')!;

async function selectWord(term: Terminal, word: 'hello' | 'world'): Promise<void> {
  await shows(term, 'hello world');
  const host = term.element!.parentElement!;
  await pointer(host, 'pointerdown');
  term.select('hello world'.indexOf(word), 0, 5);
  await pointer(host, 'mouseup');
  await vi.waitFor(() => expect(quoteMenu()).toBeDefined());
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  vi.stubGlobal('ResizeObserver', class {
    constructor(read: () => void) {
      resized = read;
    }

    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  HTMLCanvasElement.prototype.getContext = (() => null) as never;
  vi.spyOn(navigator, 'platform', 'get').mockImplementation(() => (desk.mac ? 'MacIntel' : 'Linux x86_64'));
  copied = vi.fn(async (_text: string) => true);
  menuFocus = vi.fn((_focused: boolean) => {});
  vi.stubGlobal('kimiDesktop', { writeClipboardText: copied, setTerminalMenuFocus: menuFocus });
  quoted = [];
  desk.mac = false;
  desk.terminals.clear();
  work = shells();
  store = work.store;
  desk.store = store;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('typing and output', () => {
  it('sends keys to the shell of the terminal they were typed in and shows only its output', async () => {
    await openTabs(2);
    await mount(2);
    type(terminal('pty-2'), 'ls');
    hit(terminal('pty-2'), 'Enter');
    expect(sent()).toEqual([['pty-2', 'l'], ['pty-2', 's'], ['pty-2', '\r']]);

    work.print('pty-2', 'src\r\nREADME.md\r\n');
    work.print('pty-1', 'other');
    await shows(terminal('pty-2'), 'src', 'README.md');
    await shows(terminal('pty-1'), 'other');
  });

  it('shows what was printed before the terminal was opened and says when the start was cut off', async () => {
    await openTabs(2);
    work.print('pty-1', 'ready');
    work.print('pty-2', 'first\r\n');
    work.print('pty-2', 'second\r\n');
    for (let step = 1; step < 1000; step += 1) work.print('pty-2', `\rstep ${step}`);
    await mount(2);
    await shows(terminal('pty-1'), 'ready');
    await vi.waitFor(() => {
      expect(lines(terminal('pty-2'))).toEqual(['[Earlier background output was truncated; showing the latest output]', 'second', 'step 999']);
    });
  });

  it.each([
    [3, '[process exited with code 3]'],
    [null, '[process exited]'],
  ])('says the program ended with %s, now or before the terminal was opened, and stops typing', async (code, note) => {
    await openTabs(2);
    work.end('pty-1', code);
    await mount(2);
    await shows(terminal('pty-1'), note);
    work.print('pty-2', 'bye');
    work.end('pty-2', code);
    await shows(terminal('pty-2'), 'bye', note);
    type(terminal('pty-1'), 'x');
    type(terminal('pty-2'), 'x');
    expect(sent()).toEqual([]);
  });
});

describe('keys the terminal shares with the app', () => {
  it('copies the selection with Ctrl+C and interrupts the program when nothing is selected', async () => {
    await openTabs();
    await mount();
    work.print('pty-1', 'hello world');
    await shows(terminal(), 'hello world');
    terminal().select(6, 0, 5);
    expect(hit(terminal(), 'c', { ctrlKey: true }).defaultPrevented).toBe(true);
    expect(copied.mock.calls).toEqual([['world']]);
    expect(terminal().hasSelection()).toBe(false);
    expect(sent()).toEqual([]);

    hit(terminal(), 'c', { ctrlKey: true });
    expect(sent()).toEqual([['pty-1', '\u0003']]);
    expect(copied).toHaveBeenCalledTimes(1);
  });

  it('interrupts with Ctrl+C on a Mac even when text is selected', async () => {
    desk.mac = true;
    await openTabs();
    await mount();
    work.print('pty-1', 'hello world');
    await shows(terminal(), 'hello world');
    terminal().select(6, 0, 5);
    hit(terminal(), 'c', { ctrlKey: true });
    expect(sent()).toEqual([['pty-1', '\u0003']]);
    expect(copied).not.toHaveBeenCalled();
  });

  it('clears the screen with Command+K on a Mac without telling the shell', async () => {
    desk.mac = true;
    await openTabs();
    await mount();
    work.print('pty-1', 'old\r\nolder\r\n$ ');
    await shows(terminal(), 'old', 'older', '$ ');
    expect(hit(terminal(), 'k', { metaKey: true }).defaultPrevented).toBe(true);
    await shows(terminal(), '$ ');
    expect(sent()).toEqual([]);
  });

  it.each<[name: string, mac: boolean, key: string, modifiers: KeyboardEventInit, typed: string[]]>([
    ['Ctrl+` to the app', false, '`', { ctrlKey: true }, []],
    ['Ctrl+Tab to the app', false, 'Tab', { ctrlKey: true }, []],
    ['Command+B to the app on a Mac', true, 'b', { metaKey: true }, []],
    ['Enter to the shell on a Mac', true, 'Enter', {}, ['\r']],
    ['Ctrl+B to the shell', false, 'b', { ctrlKey: true }, ['\u0002']],
    ['Ctrl+K to the shell', false, 'k', { ctrlKey: true }, ['\u000B']],
  ])('leaves %s', async (_name, mac, key, modifiers, typed) => {
    desk.mac = mac;
    await openTabs();
    await mount();
    hit(terminal(), key, modifiers);
    expect(sent().map(([, data]) => data)).toEqual(typed);
  });
});

describe('selected terminal text', () => {
  it('goes to the chat from the menu next to the selection', async () => {
    await openTabs();
    await mount();
    work.print('pty-1', 'hello world');
    await selectWord(terminal(), 'world');
    quoteMenu()!.click();
    await settle();
    expect(quoted).toEqual([{ action: 'quote', quote: 'world' }]);
    expect(quoteMenu()).toBeUndefined();
    expect(terminal().hasSelection()).toBe(false);
  });

  it('gets its menu when the pointer is let go outside the terminal', async () => {
    await openTabs();
    await mount();
    work.print('pty-1', 'hello world');
    await shows(terminal(), 'hello world');
    await pointer(terminal().element!.parentElement!, 'pointerdown');
    terminal().select(6, 0, 5);
    await pointer(document, 'pointerup');
    await vi.waitFor(() => expect(quoteMenu()).toBeDefined());
    quoteMenu()!.click();
    await settle();
    expect(quoted).toEqual([{ action: 'quote', quote: 'world' }]);
  });

  it('keeps its menu in the side panel when the terminal panel closes', async () => {
    await openTabs(2);
    await mount(2);
    work.print('pty-1', 'hello world');
    await sendToSidePanel();
    await selectWord(terminal(), 'world');
    store.closePanel();
    await settle();
    expect(quoteMenu()).toBeDefined();
  });

  it('loses its menu when another terminal is chosen or the panel closes, but stays selected', async () => {
    await openTabs(2);
    store.activateTab('pty-1');
    await mount(2);
    work.print('pty-1', 'hello world');
    await selectWord(terminal(), 'world');
    store.activateTab('pty-2');
    await settle();
    expect(quoteMenu()).toBeUndefined();
    expect(terminal().getSelection()).toBe('world');

    store.activateTab('pty-1');
    await settle();
    await selectWord(terminal(), 'hello');
    store.closePanel();
    await settle();
    expect(quoteMenu()).toBeUndefined();
    expect(quoted).toEqual([]);
  });
});

describe('focus and size', () => {
  it('takes the keyboard when it opens and hands terminal menu keys back when it is left', async () => {
    await openTabs(2);
    await mount(2);
    expect(document.activeElement).toBe(inputOf(terminal('pty-2')));
    expect(menuFocus.mock.calls).toEqual([[true]]);
    messageBox().focus();
    expect(menuFocus.mock.calls).toEqual([[true], [false]]);

    store.activateTab('pty-1');
    await settle();
    expect(document.activeElement).toBe(inputOf(terminal('pty-1')));
    messageBox().focus();
    store.closePanel();
    await settle();
    store.openPanel('/repo');
    await settle();
    expect(document.activeElement).toBe(inputOf(terminal('pty-1')));
    menuFocus.mockClear();
    store.closePanel();
    await settle();
    expect(menuFocus.mock.calls).toEqual([[false]]);
  });

  it('leaves the keyboard with the tab bar while tabs are walked', async () => {
    await openTabs(2);
    render(Shells);
    const filesTab = screen.getByText('Files tab');
    filesTab.focus();
    await vi.waitFor(() => expect(desk.terminals.size).toBe(2));
    await settle();
    store.activateTab('pty-1');
    await settle();
    expect(document.activeElement).toBe(filesTab);
  });

  it('tells the shell its size once after the panel stops moving, and never while it is hidden', async () => {
    await openTabs();
    await mount();
    const host = terminal().element!.parentElement!;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    resized();
    await vi.advanceTimersByTimeAsync(100);
    expect(work.bridge.nativeTerminalResize).not.toHaveBeenCalled();

    Object.defineProperties(host, { clientWidth: { value: 800 }, clientHeight: { value: 300 } });
    resized();
    await vi.advanceTimersByTimeAsync(60);
    resized();
    await vi.advanceTimersByTimeAsync(99);
    expect(work.bridge.nativeTerminalResize).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(work.bridge.nativeTerminalResize.mock.calls).toEqual([['pty-1', 80, 24]]);
    vi.useRealTimers();
    terminal().resize(100, 30);
    expect(work.bridge.nativeTerminalResize.mock.calls.slice(1)).toEqual([['pty-1', 100, 30]]);
  });

  it('fits a terminal at once when its tab is chosen or the panel opens again', async () => {
    await openTabs(2);
    await mount(2);
    giveRoom();
    const fits = vi.spyOn(FitAddon.prototype, 'proposeDimensions').mockReturnValue({ cols: 90, rows: 20 });
    store.activateTab('pty-1');
    await settle();
    expect(work.bridge.nativeTerminalResize.mock.lastCall).toEqual(['pty-1', 90, 20]);

    store.closePanel();
    fits.mockReturnValue({ cols: 50, rows: 10 });
    await settle();
    store.openPanel('/repo');
    await settle();
    expect(work.bridge.nativeTerminalResize.mock.lastCall).toEqual(['pty-1', 50, 10]);
  });

  it('changes the font of an open terminal at once and then tells the shell its new size', async () => {
    useFontPrefs().setFontPref('terminal', { mode: 'custom', families: ['Hack'], size: 14 });
    await openTabs();
    await mount();
    expect(terminal().options.fontSize).toBe(14);
    giveRoom();
    vi.spyOn(FitAddon.prototype, 'proposeDimensions').mockReturnValue({ cols: 70, rows: 20 });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    useFontPrefs().setFontPref('terminal', { mode: 'custom', families: ['Fira Code'], size: 18 });
    await nextTick();
    expect(terminal().options.fontSize).toBe(18);
    expect(terminal().options.fontFamily).toMatch(/^"?Fira Code"?, /);
    await vi.advanceTimersByTimeAsync(100);
    expect(work.bridge.nativeTerminalResize.mock.lastCall).toEqual(['pty-1', 70, 20]);
    expect(terminal().cols).toBe(70);
  });
});

it('keeps its text and types once after moving to the side panel', async () => {
  await openTabs();
  await mount();
  work.print('pty-1', 'still here\r\n');
  await shows(terminal(), 'still here');
  store.moveTabToPanel('pty-1');
  await settle();

  const side = document.querySelector('[aria-label="Side panel"]')!;
  expect(side.contains(terminal().element!)).toBe(true);
  expect(document.activeElement).toBe(inputOf(terminal()));
  work.print('pty-1', 'and more');
  await shows(terminal(), 'still here', 'and more');
  hit(terminal(), 'Enter');
  expect(sent()).toEqual([['pty-1', '\r']]);
});

it('works after it was sent to the side panel while it was still opening, and after coming back', async () => {
  await openTabs();
  render(Shells);
  store.moveTabToPanel('pty-1');
  await vi.waitFor(() => expect(desk.terminals.size).toBe(1));
  await settle();
  work.print('pty-1', 'ready');
  await shows(terminal(), 'ready');

  store.moveTabToBottom('pty-1', 0);
  await settle();
  expect(document.querySelector('[aria-label="Side panel"]')).toBeNull();
  expect(document.body.contains(terminal().element!)).toBe(true);
  work.print('pty-1', ' again');
  await shows(terminal(), 'ready again');
  hit(terminal(), 'Enter');
  expect(sent()).toEqual([['pty-1', '\r']]);

  await sendToSidePanel();
  work.print('pty-1', ' and again');
  await shows(terminal(), 'ready again and again');
  type(terminal(), 'x');
  expect(sent().at(-1)).toEqual(['pty-1', 'x']);
});

it.each([
  ['the newest line stays in view', 176, 185],
  ['the lines being read stay in view', 40, 40],
])('fits the side panel after moving, and %s', async (_name, from, to) => {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(320);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(20);
  await openTabs();
  await mount();
  giveRoom();
  work.print('pty-1', Array.from({ length: 200 }, (_, index) => `line ${index}`).join('\r\n'));
  await vi.waitFor(() => expect(lines(terminal())).toHaveLength(200));
  await new Promise(resolve => requestAnimationFrame(resolve));
  terminal().scrollToLine(from);
  vi.spyOn(FitAddon.prototype, 'proposeDimensions').mockReturnValue({ cols: 60, rows: 15 });
  expect(terminal().buffer.active.viewportY).toBe(from);
  await sendToSidePanel();
  expect(work.bridge.nativeTerminalResize.mock.lastCall).toEqual(['pty-1', 60, 15]);
  expect(terminal().buffer.active.viewportY).toBe(to);
});
