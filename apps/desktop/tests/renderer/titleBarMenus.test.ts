// @vitest-environment jsdom
import { h, reactive } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CustomTitleBar from '../../src/renderer/components/window/CustomTitleBar.vue';
import { setSessionMentions } from '../../src/renderer/core/composables';
import { cleanup, render, screen, settle } from './features/helpers/dom';

type MenuRequest = { id: string; x: number; y: number };

const opened: string[] = [];
const places: Array<[number, number]> = [];
const closers: Array<() => void> = [];
const sent: unknown[][] = [];
let props: { sidebarCollapsed: boolean; fullscreen: boolean };
let editor: HTMLTextAreaElement;

function menu(name: string): HTMLButtonElement {
  return screen.getByRole('button', { name }) as HTMLButtonElement;
}

function expanded(): string[] {
  return ['File', 'Edit', 'View', 'Help'].filter((name) => menu(name).getAttribute('aria-expanded') === 'true');
}

function press(key: string, init: KeyboardEventInit = {}): boolean {
  return document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
}

function keyup(key: string, init: KeyboardEventInit = {}): boolean {
  return document.activeElement!.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true, ...init }));
}

function tapAlt(): void {
  press('Alt', { altKey: true });
  expect(keyup('Alt')).toBe(false);
}

describe('the application menus in the title bar', () => {
  beforeEach(async () => {
    opened.length = 0;
    places.length = 0;
    closers.length = 0;
    sent.length = 0;
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal('kimiDesktop', {
      popupWindowsMenu: ({ id, x, y }: MenuRequest) => {
        opened.push(id);
        places.push([x, y]);
        return new Promise<{ opened: boolean }>((resolve) => { closers.push(() => resolve({ opened: true })); });
      },
      getUpdateStatus: async () => ({ state: 'idle' }),
      onUpdateStatus: () => () => {},
    });
    setSessionMentions(false);
    props = reactive({ sidebarCollapsed: false, fullscreen: false });
    render({
      setup: () => () => [
        h(CustomTitleBar, {
          ...props,
          onToggleSidebar: () => { sent.push(['toggleSidebar']); },
          onNavigate: (direction: string) => { sent.push(['navigate', direction]); },
        }),
        h('textarea', { 'aria-label': 'Prompt' }),
      ],
    });
    await settle();
    editor = screen.getByLabel('Prompt') as HTMLTextAreaElement;
    editor.focus();
  });

  afterEach(() => {
    cleanup();
    setSessionMentions(false);
    vi.unstubAllGlobals();
  });

  it('opens a menu with the mouse, follows the pointer and forgets a menu that closed late', async () => {
    menu('File').getBoundingClientRect = () => new DOMRect(10, 0, 40, 32);
    menu('Edit').getBoundingClientRect = () => new DOMRect(50, 0, 40, 32);
    menu('Edit').dispatchEvent(new MouseEvent('mouseenter'));
    expect(opened).toEqual([]);

    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    menu('File').dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    menu('File').click();
    await settle();
    expect(expanded()).toEqual(['File']);
    menu('File').dispatchEvent(new MouseEvent('mouseenter'));
    menu('Edit').dispatchEvent(new MouseEvent('mouseenter'));
    await settle();
    expect(opened).toEqual(['file', 'edit']);
    expect(places).toEqual([[10, 32], [50, 32]]);

    closers[0]!();
    await settle();
    expect(expanded()).toEqual(['Edit']);
    closers[1]!();
    await settle();
    expect(expanded()).toEqual([]);
    menu('View').dispatchEvent(new MouseEvent('mouseenter'));
    expect(opened).toEqual(['file', 'edit']);
  });

  it.each([['f', 'file'], ['E', 'edit'], ['v', 'view'], ['h', 'help']])('opens with Alt+%s and leaves the cursor in the prompt', async (key, id) => {
    expect(press(key, { altKey: true })).toBe(false);
    await settle();

    expect(opened).toEqual([id]);
    expect(document.activeElement).toBe(editor);
  });

  it.each([
    ['plain letters', 'f', {}],
    ['another letter with Alt', 'x', { altKey: true }],
    ['Ctrl+Alt', 'f', { altKey: true, ctrlKey: true }],
    ['Alt+Shift', 'f', { altKey: true, shiftKey: true }],
  ])('leaves %s to the prompt', (_case, key, init) => {
    expect(press(key, init)).toBe(true);
    expect(opened).toEqual([]);
  });

  it('walks through the menus with Alt and the arrow keys and returns to the prompt with Escape', () => {
    tapAlt();
    expect(document.activeElement).toBe(menu('File'));
    press('ArrowLeft');
    expect(document.activeElement).toBe(menu('Help'));
    expect(press('ArrowRight')).toBe(false);
    press('ArrowRight');
    expect(document.activeElement).toBe(menu('Edit'));
    expect(press('Escape')).toBe(false);
    expect(document.activeElement).toBe(editor);

    tapAlt();
    expect(document.activeElement).toBe(menu('File'));
    tapAlt();
    expect(document.activeElement).toBe(editor);
    expect(opened).toEqual([]);

    tapAlt();
    press('v', { altKey: true });
    expect(opened).toEqual(['view']);
    expect(document.activeElement).toBe(editor);
  });

  it('uses up the Escape that leaves the menus, so that it does not stop the running turn', () => {
    const free: string[] = [];
    const page = new AbortController();
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) free.push(document.activeElement!.getAttribute('aria-label') ?? '');
    }, { signal: page.signal });
    tapAlt();
    press('Escape');
    expect(document.activeElement).toBe(editor);
    expect(free).toEqual([]);
    press('Escape');
    page.abort();
    expect(free).toEqual(['Prompt']);
  });

  it.each(['Enter', ' ', 'ArrowDown'])('opens the menu under the cursor with "%s"', async (key) => {
    tapAlt();
    press('ArrowRight');
    expect(press(key)).toBe(false);
    await settle();

    expect(opened).toEqual(['edit']);
    expect(document.activeElement).toBe(editor);
  });

  it('returns to where Tab came from, and forgets it once the user moved on', () => {
    menu('View').focus();
    press('Escape');
    expect(document.activeElement).toBe(editor);

    tapAlt();
    const toggle = screen.getByRole('button', { name: 'Collapse sidebar' });
    toggle.focus();
    expect(press('Escape')).toBe(true);
    expect(document.activeElement).toBe(toggle);
    tapAlt();
    expect(document.activeElement).toBe(menu('File'));
    press('Escape');
    expect(document.activeElement).toBe(toggle);
  });

  it('leaves a key alone that something else already used', async () => {
    const used = (event: Event) => { event.preventDefault(); };
    document.addEventListener('keydown', used);
    document.addEventListener('keyup', used);
    press('f', { altKey: true });
    tapAlt();
    await settle();
    document.removeEventListener('keydown', used);
    document.removeEventListener('keyup', used);
    expect(opened).toEqual([]);
    expect(document.activeElement).toBe(editor);
  });

  it('does not enter the menus after an Alt shortcut or with another key held', () => {
    expect(press('Alt', { altKey: true })).toBe(false);
    press('x', { altKey: true });
    keyup('Alt');
    expect(document.activeElement).toBe(editor);

    expect(press('Alt', { altKey: true, ctrlKey: true })).toBe(true);
    keyup('Alt', { ctrlKey: true });
    expect(document.activeElement).toBe(editor);
  });

  it('stays quiet in a desktop app without native menus', async () => {
    vi.stubGlobal('kimiDesktop', {});
    menu('File').click();
    await settle();
    expect(expanded()).toEqual([]);
  });

  it('folds the sidebar and says which way', async () => {
    screen.getByRole('button', { name: 'Collapse sidebar' }).click();
    props.sidebarCollapsed = true;
    await settle();
    screen.getByRole('button', { name: 'Expand sidebar' }).click();
    expect(sent).toEqual([['toggleSidebar'], ['toggleSidebar']]);
  });
});
