// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { TERMINAL_ANSI_SLOTS, TERMINAL_MINIMUM_CONTRAST_RATIO, TERMINAL_THEME_FALLBACKS } from '../../../src/renderer/ui';
import type { ITerminalOptions, ITheme } from '@xterm/xterm';

const mocks = vi.hoisted(() => ({
  isDark: null as null | { value: boolean },
  createdOptions: [] as ITerminalOptions[],
  themeAssignments: [] as ITheme[],
}));

vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    options: ITerminalOptions;
    textarea = document.createElement('textarea');
    cols = 60;
    rows = 6;

    constructor(initOptions: ITerminalOptions) {
      mocks.createdOptions.push(initOptions);
      const state = { ...initOptions };
      this.options = new Proxy(state, {
        set(target, prop, value) {
          Reflect.set(target, prop, value);
          if (prop === 'theme' && value) mocks.themeAssignments.push(value as ITheme);
          return true;
        },
      });
    }

    loadAddon(): void {}
    open(): void {}
    reset(): void {}
    write(): void {}
    dispose(): void {}
  }
  return { Terminal: MockTerminal };
});
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void {} } }));
vi.mock('../../../src/renderer/core/composables', () => ({
  useIsDark: () => {
    mocks.isDark ??= ref(false);
    return mocks.isDark;
  },
}));
vi.mock('../../../src/renderer/client/composables', () => ({
  useTerminalFonts: () => ({
    readOptions: () => ({ fontFamily: 'monospace', fontSize: 13 }),
  }),
}));

import TerminalFontPreview from '../../../src/renderer/features/settings/TerminalFontPreview.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;
const originalFontsDescriptor = Object.getOwnPropertyDescriptor(document, 'fonts');
const originalResizeObserver = globalThis.ResizeObserver;

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  mocks.createdOptions.length = 0;
  mocks.themeAssignments.length = 0;
  if (mocks.isDark) mocks.isDark.value = false;
  if (originalFontsDescriptor) Object.defineProperty(document, 'fonts', originalFontsDescriptor);
  else delete (document as { fonts?: unknown }).fonts;
  globalThis.ResizeObserver = originalResizeObserver;
});

describe('TerminalFontPreview xterm theme parity', () => {
  it('uses the shared 16-color ANSI palette and minimumContrastRatio and updates on theme switch', async () => {
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready: Promise.resolve() },
    });
    globalThis.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    mocks.isDark = ref(false);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({ render: () => h(TerminalFontPreview) });
    app.mount(host);
    await vi.waitFor(() => {
      expect(mocks.createdOptions).toHaveLength(1);
    });
    const init = mocks.createdOptions[0]!;
    expect(init.minimumContrastRatio).toBe(TERMINAL_MINIMUM_CONTRAST_RATIO);
    for (const slot of TERMINAL_ANSI_SLOTS) {
      expect(init.theme?.[slot]).toBe(TERMINAL_THEME_FALLBACKS.light[slot]);
    }

    mocks.isDark.value = true;
    await nextTick();

    expect(mocks.themeAssignments.at(-1)).toEqual(TERMINAL_THEME_FALLBACKS.dark);
  });
});
