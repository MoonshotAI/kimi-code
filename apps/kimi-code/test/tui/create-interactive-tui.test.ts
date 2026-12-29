import chalk from 'chalk';
import {
  TuiAltScreen,
  TuiDomScreen,
  TuiMainScreen,
  type Component,
  type TuiAltScreenOptions,
  type TuiDomScreenOptions,
  type TuiMode,
} from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import { describe, expect, it, vi } from 'vitest';

import { CLICK_GUARD_MS } from '#/tui/constant/terminal';
import { createInteractiveTui, TuiRendererSession, type ActiveTuiRenderer } from '#/tui/tui-renderer';
import { openUrl } from '#/utils/open-url';

const hostOptions = vi.hoisted(() => new WeakMap<object, TuiDomScreenOptions & TuiAltScreenOptions>());
const clipboardText = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn<(text: string) => Promise<'native' | 'osc52'>>(async () => 'osc52'),
}));

vi.mock('#/utils/clipboard/clipboard-text', () => clipboardText);
vi.mock('#/utils/clipboard/clipboard-native', () => ({ clipboard: { getText: async () => 'pasted' } }));
vi.mock('@moonshot-ai/pi-tui', async (importOriginal) => {
  const pi = await importOriginal<typeof import('@moonshot-ai/pi-tui')>();
  class RecordedTuiAltScreen extends pi.TuiAltScreen {
    constructor(...args: ConstructorParameters<typeof pi.TuiAltScreen>) {
      super(...args);
      hostOptions.set(this, args[3] ?? {});
    }
  }
  class RecordedTuiDomScreen extends pi.TuiDomScreen {
    constructor(...args: ConstructorParameters<typeof pi.TuiDomScreen>) {
      super(...args);
      hostOptions.set(this, args[1] ?? {});
    }
  }
  return { ...pi, TuiAltScreen: RecordedTuiAltScreen, TuiDomScreen: RecordedTuiDomScreen };
});

function createHost(mode: TuiMode, tuiDom: boolean): ActiveTuiRenderer {
  const host: ActiveTuiRenderer = createInteractiveTui({
    mode,
    tuiDom,
    terminal: new VirtualTerminal(80, 24),
    copyOnSelect: false,
    wheelScrollLines: 'auto',
    getUi: () => host,
  });
  return host;
}

describe('createInteractiveTui', () => {
  it.each([false, true])('ignores stale focus when a right-click paste is pending (DOM: %s)', async (tuiDom) => {
    const host = createHost('fullscreen', tuiDom);
    const paste = hostOptions.get(host)?.onRightClickPaste;
    const editor = { render: () => [], invalidate: () => {}, handleInput: vi.fn() };
    const recover = vi.fn();
    host.recoverTerminalFocus = recover;
    host.setFocus(editor);
    paste?.();
    host.setFocus(null);
    await Promise.resolve();
    expect(editor.handleInput).not.toHaveBeenCalled();

    host.setFocus(editor);
    paste?.();
    host.recoverTerminalFocus = vi.fn();
    await vi.waitFor(() => expect(editor.handleInput).toHaveBeenCalledOnce());
    expect(recover).not.toHaveBeenCalled();
    expect(host.recoverTerminalFocus).not.toHaveBeenCalled();
  });

  it.each([false, true])('creates the main screen for regular mode when tuiDom is %s', (tuiDom) => {
    expect(createHost('regular', tuiDom)).toBeInstanceOf(TuiMainScreen);
  });

  it.each([
    { host: 'TuiAltScreen', tuiDom: false, created: TuiAltScreen, notCreated: TuiDomScreen },
    { host: 'TuiDomScreen', tuiDom: true, created: TuiDomScreen, notCreated: TuiAltScreen },
  ])('creates $host for fullscreen mode when tuiDom is $tuiDom, with the fullscreen options of the app', async ({ tuiDom, created, notCreated }) => {
    const host = createHost('fullscreen', tuiDom);
    expect(host).toBeInstanceOf(created);
    expect(host).not.toBeInstanceOf(notCreated);
    const options = hostOptions.get(host);
    expect(Object.keys(options ?? {}).toSorted()).toEqual([
      ...(tuiDom ? ['colorMode'] : []),
      'copyOnSelect',
      'copySelection',
      'labels',
      'onRightClickPaste',
      'openUrl',
      'refocusMouseGuardMs',
      ...(tuiDom ? [] : ['scrollToEndIndicator']),
      'wheelScrollLines',
    ]);
    expect(options?.colorMode).toBe(tuiDom ? ['none', '16color', '256color', 'truecolor'][chalk.level] : undefined);
    expect(options).toMatchObject({ openUrl, refocusMouseGuardMs: CLICK_GUARD_MS, copyOnSelect: false, wheelScrollLines: 'auto' });
    expect(options?.scrollToEndIndicator?.().includes('↓ Jump to bottom') ?? false).toBe(!tuiDom);
    await expect(options?.copySelection?.('selected text')).resolves.toBe('Copied via terminal');
    expect(clipboardText.copyTextToClipboard).toHaveBeenLastCalledWith('selected text');

    const pasted: string[] = [];
    const editor: Component = { render: () => [], invalidate: () => {}, handleInput: (data) => pasted.push(data) };
    host.setFocus(editor);
    const recover = vi.fn();
    host.recoverTerminalFocus = recover;
    options?.onRightClickPaste?.();
    await vi.waitFor(() => {
      expect(pasted).toEqual(['\u001B[200~pasted\u001B[201~']);
    });
    expect(recover).toHaveBeenCalledOnce();
  });
});

describe('TuiRendererSession with tuiDom on', () => {
  it('creates the DOM host when the user switches from regular to fullscreen', () => {
    const session = new TuiRendererSession({
      terminal: new VirtualTerminal(80, 24),
      initialMode: 'regular',
      copyOnSelect: true,
      tuiDom: true,
    });
    expect(session.ui).toBeInstanceOf(TuiMainScreen);

    expect(session.switchMode('fullscreen', { copyOnSelect: true, onBeforeStart: () => {} })).toEqual({
      status: 'switched',
      from: 'regular',
      to: 'fullscreen',
    });
    expect(session.ui).toBeInstanceOf(TuiDomScreen);
    session.ui.stop();
  });
});
