// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppModel } from '../../../src/renderer/core/api';
import { closeComposer, eventually, installComposerBrowser, MODELS, openComposer } from './helpers/composerPage';
import { containing, getByRole, msg, press, queryAllByRole, screen, settle, textOf, typeInto } from './helpers/dom';

const CATALOG: AppModel[] = [
  ...MODELS,
  { id: 'zeta/one', provider: 'zeta', model: 'one', displayName: 'Zeta One', maxContextSize: 100_000, capabilities: ['thinking'], supportEfforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
  { id: 'zeta/two', provider: 'zeta', model: 'two', displayName: 'Zeta Two', maxContextSize: 100_000 },
];

afterEach(() => {
  vi.useRealTimers();
  closeComposer();
});

const pill = (name: string) => screen.getByRole('button', { name });
const checked = (role: string) => queryAllByRole(document.body, role).filter((row) => row.getAttribute('aria-checked') === 'true').map(textOf);

describe('choosing a model from the menu', () => {
  beforeEach(() => installComposerBrowser());

  const openMenu = async () => {
    const page = await openComposer({ models: CATALOG });
    pill('Atlas · High').click();
    await settle();
    return page;
  };
  const key = async (...names: string[]): Promise<void> => {
    for (const name of names) {
      const { defaultPrevented } = press(document.activeElement ?? document.body, name);
      expect([name, defaultPrevented]).toEqual([name, true]);
      await settle();
    }
  };
  const row = (name: string, role = 'menuitemradio') => getByRole(document.body, role, { name });
  const rows = (role = 'menuitemradio') => queryAllByRole(document.body, role).map(textOf);
  const closeMenu = async (): Promise<void> => {
    document.body.click();
    await eventually(() => expect(screen.queryAllByRole('menu')).toHaveLength(0));
  };
  const action = (key: string) => screen.getByRole('menuitem', { name: (text) => text.startsWith(msg(key)) });

  it('works with the keyboard alone: another provider, one of its models, a thinking level', async () => {
    const page = await openMenu();
    await key('ArrowUp', 'ArrowUp', 'ArrowRight');
    expect(rows().slice(-2)).toEqual(['acme', 'zeta']);
    expect(checked('menuitemradio')).toContain('acme');
    await key('ArrowUp', 'Enter');
    expect(checked('menuitemradio')).toContain('zeta');
    expect(rows()).toContain('Zeta One');
    expect(rows()).not.toContain('Borea');
    await key('ArrowLeft');
    expect(rows()).not.toContain('zeta');

    await key('ArrowUp', 'ArrowUp');
    expect(press(document.activeElement!, 'ArrowRight').defaultPrevented).toBe(false);
    await settle();
    expect(pill('Atlas · High')).toBeDefined();
    await key('Enter');
    expect(checked('menuitemradio')).toEqual(['Zeta One']);
    expect(pill('Zeta One · Medium')).toBeDefined();
    await key('ArrowUp', 'ArrowUp', 'ArrowRight');
    expect(rows().slice(-3)).toEqual(['Low', 'Medium', 'High']);
    await key('ArrowUp');
    press(document.activeElement!, 'Shift');
    await settle();
    expect(document.activeElement).not.toBe(screen.getByRole('textbox', { name: msg('status.searchModels') }));
    expect(checked('menuitemradio')).toEqual(['Zeta One', 'Medium']);
    await key('Enter');
    expect(checked('menuitemradio')).toEqual(['Zeta One', 'Low']);
    expect(page.updateSession).not.toHaveBeenCalled();

    await closeMenu();
    await eventually(() => expect(pill('Zeta One · Low')).toBeDefined());
    await eventually(() => expect(page.updateSession.mock.calls.map(([, patch]) => patch)).toEqual([
      expect.objectContaining({ model: 'zeta/one' }),
      expect.objectContaining({ thinking: 'low' }),
    ]));
  });

  it('closes the level list first, then the menu, and Escape changes nothing', async () => {
    const page = await openMenu();
    action('status.statusThinking').click();
    await settle();
    row('Low').click();
    await settle();
    expect(pill('Atlas · Low')).toBeDefined();
    await key('Escape');
    expect(rows()).not.toContain('Low');
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    await key('Escape');
    await eventually(() => expect(screen.queryAllByRole('menu')).toHaveLength(0));
    expect(pill('Atlas · High')).toBeDefined();
    expect(page.updateSession).not.toHaveBeenCalled();
  });

  it('starts a search as soon as the user types and asks for the thinking level of a match', async () => {
    const page = await openMenu();
    press(document.activeElement!, 'z');
    await settle();
    const search = document.activeElement as HTMLInputElement;
    expect(search.placeholder).toBe(msg('status.searchModels'));
    typeInto(search, 'zeta');
    await settle();
    expect(rows('menuitem')).toEqual(['Zeta One zeta', 'Zeta Two zeta'].map((name) => expect.stringContaining(name.split(' ')[1]!)));
    await key('ArrowRight');
    expect(rows()).toEqual(['Off', 'Low', 'Medium', 'High']);
    await key('Escape');
    expect(rows()).toEqual([]);
    await key('ArrowRight', 'ArrowUp', 'Enter');
    expect(search.value).toBe('');
    expect(checked('menuitemradio')).toContain('Zeta One');
    expect(checked('menuitemradio')).not.toContain('Atlas');
    const scrolledTo = vi.mocked(HTMLElement.prototype.scrollIntoView).mock.contexts.at(-1) as HTMLElement;
    expect(queryAllByRole(document.body, 'menuitemradio', { name: containing('Zeta One') })).toContain(scrolledTo);
    expect(pill('Zeta One · High')).toBeDefined();
    expect(textOf(action('status.switchProvider'))).toContain('zeta');
    await key('ArrowDown', 'ArrowUp', 'Enter');
    expect(pill('Zeta One · High')).toBeDefined();
    await closeMenu();
    await eventually(() => expect(page.updateSession.mock.calls.map(([, patch]) => patch)).toEqual([
      expect.objectContaining({ model: 'zeta/one' }),
      expect.objectContaining({ thinking: 'high' }),
    ]));
  });

  it('opens a list for the row under the pointer, unless the pointer only passes by', async () => {
    await openMenu();
    vi.useFakeTimers();
    const hover = async (target: HTMLElement, ms: number): Promise<void> => {
      target.dispatchEvent(new MouseEvent('mouseenter'));
      await vi.advanceTimersByTimeAsync(ms);
    };
    const leave = async (target: HTMLElement): Promise<void> => {
      target.dispatchEvent(new MouseEvent('mouseleave'));
      await vi.advanceTimersByTimeAsync(1_000);
    };
    const thinking = action('status.statusThinking');
    await hover(thinking, 1);
    await leave(thinking);
    expect(rows()).not.toContain('Low');
    await hover(thinking, 1_000);
    expect(rows().slice(-2)).toEqual(['Low', 'High']);
    await hover(action('status.switchProvider'), 1_000);
    expect(rows().slice(-2)).toEqual(['acme', 'zeta']);
    await hover(row('Borea'), 1);
    expect(rows()).not.toContain('zeta');

    await hover(row('Borea'), 1_000);
    expect(textOf(screen.getByRole('tooltip', { name: containing('Borea') }))).toContain('acme');
    await leave(row('Borea'));
    expect(screen.queryAllByRole('tooltip')).toHaveLength(0);

    row('Borea').click();
    await settle();
    await hover(action('status.switchProvider'), 1_000);
    expect(rows()).toContain('zeta');
    await hover(thinking, 1_000);
    expect(thinking.getAttribute('aria-disabled')).toBe('true');
    expect(rows()).not.toContain('Low');
    expect(rows()).not.toContain('zeta');
  });

  it('shows the levels of the match under the pointer and none for a model without levels', async () => {
    await openMenu();
    typeInto(screen.getByRole('textbox', { name: msg('status.searchModels') }) as HTMLInputElement, 'zeta');
    await settle();
    vi.useFakeTimers();
    const [one, two] = screen.getAllByRole('menuitem');
    one!.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(rows()).toEqual(['Off', 'Low', 'Medium', 'High']);
    two!.dispatchEvent(new MouseEvent('mouseenter'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(rows()).toEqual([]);
  });
});

describe('choosing a model on a phone', () => {
  beforeEach(() => installComposerBrowser({ mobile: true }));

  const openSheet = async () => {
    const page = await openComposer({ models: CATALOG });
    pill('Atlas · High').click();
    await settle();
    return page;
  };
  const sheet = (title: string) => screen.queryByRole('dialog', { name: title });
  const key = async (...names: string[]): Promise<void> => {
    for (const name of names) {
      press(document, name);
      await settle();
    }
  };
  const closeSheet = async (): Promise<void> => {
    screen.getByRole('button', { name: msg('mobile.closeSheet') }).click();
    await eventually(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
  };

  it('takes a provider, a model and a level from an attached keyboard', async () => {
    const page = await openSheet();
    await key('ArrowUp', 'ArrowUp');
    await key('ArrowDown', 'ArrowDown');
    await key('ArrowDown');
    screen.getByRole('button', { name: (text) => text.startsWith(msg('status.switchProvider')) }).click();
    await settle();
    expect(sheet(msg('status.switchProvider'))).not.toBeNull();
    await key('ArrowDown', 'Enter');
    expect(checked('radio')).toEqual(['zeta']);
    await key('ArrowLeft');
    expect(sheet(msg('status.switchModel'))).not.toBeNull();
    screen.getByRole('radio', { name: 'Zeta One' }).click();
    await settle();

    screen.getByRole('button', { name: (text) => text.startsWith(msg('status.statusThinking')) }).click();
    await settle();
    await key('ArrowUp', 'Enter');
    expect(checked('radio')).toEqual(['Low']);
    expect(page.updateSession).not.toHaveBeenCalled();
    await key('Escape');
    expect(sheet(msg('status.switchModel'))).not.toBeNull();
    await closeSheet();
    await eventually(() => expect(page.updateSession.mock.calls.map(([, patch]) => patch)).toEqual([
      expect.objectContaining({ model: 'zeta/one' }),
      expect.objectContaining({ thinking: 'low' }),
    ]));
  });

  it('asks for the level of a model found by search, and Back returns to the search', async () => {
    const page = await openSheet();
    const search = screen.getByRole('textbox', { name: msg('status.searchModels') }) as HTMLInputElement;
    search.focus();
    typeInto(search, 'zeta');
    await settle();
    await key('Enter');
    expect(sheet('Zeta One')).not.toBeNull();
    await key('Escape');
    expect(sheet(msg('status.switchModel'))).not.toBeNull();
    const again = screen.getByRole('textbox', { name: msg('status.searchModels') }) as HTMLInputElement;
    expect(document.activeElement).toBe(again);
    expect(again.value).toBe('zeta');

    typeInto(again, '');
    again.blur();
    await settle();
    screen.getByRole('button', { name: (text) => text.startsWith(msg('status.switchProvider')) }).click();
    await settle();
    await key('ArrowLeft');
    expect(document.activeElement?.tagName).not.toBe('INPUT');
    typeInto(screen.getByRole('textbox', { name: msg('status.searchModels') }) as HTMLInputElement, 'zeta');
    await settle();

    await key('Enter', 'ArrowDown', 'Enter');
    expect(checked('radio')).toContain('Zeta One');
    expect(checked('radio')).not.toContain('Atlas');
    await closeSheet();
    await eventually(() => expect(page.updateSession.mock.calls.map(([, patch]) => patch)).toEqual([
      expect.objectContaining({ model: 'zeta/one' }),
      expect.objectContaining({ thinking: 'low' }),
    ]));
  });

  it('opens the details of a cut-off name on a long press, but not while the list is being scrolled', async () => {
    await openSheet();
    vi.useFakeTimers();
    const borea = screen.getByRole('radio', { name: 'Borea' });
    for (const part of borea.querySelectorAll('span')) Object.defineProperty(part, 'scrollWidth', { configurable: true, value: 500 });
    const touch = (type: string, clientY: number) =>
      borea.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: 10, clientY }), { pointerType: 'touch' }));
    touch('pointerdown', 10);
    touch('pointermove', 40);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sheet('Borea')).toBeNull();
    touch('pointerdown', 10);
    touch('pointermove', 12);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sheet('Borea')).not.toBeNull();
  });
});
