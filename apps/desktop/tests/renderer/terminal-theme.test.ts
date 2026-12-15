// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, h, nextTick, ref, type App } from 'vue';
import { TERMINAL_ANSI_SLOTS, TERMINAL_MINIMUM_CONTRAST_RATIO } from '@moonshot-ai/app-ui';
import type { ITerminalOptions, ITheme } from '@xterm/xterm';

const mocks = vi.hoisted(() => ({
  isDark: null as null | { value: boolean },
  createdOptions: [] as ITerminalOptions[],
  instances: [] as Array<{ options: ITerminalOptions; themeAssignments: ITheme[] }>,
}));

vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@xterm/xterm', () => {
  class MockTerminal {
    options: ITerminalOptions;
    element = document.createElement('div');
    cols = 80;
    rows = 24;
    buffer = { active: { viewportY: 0, baseY: 0 } };
    private readonly record: { options: ITerminalOptions; themeAssignments: ITheme[] };

    constructor(initOptions: ITerminalOptions) {
      mocks.createdOptions.push(initOptions);
      const record = { options: { ...initOptions }, themeAssignments: [] as ITheme[] };
      this.record = record;
      mocks.instances.push(record);
      this.options = new Proxy(record.options, {
        set(target, prop, value) {
          Reflect.set(target, prop, value);
          if (prop === 'theme' && value) record.themeAssignments.push(value as ITheme);
          return true;
        },
      });
    }

    loadAddon(): void {}
    open(parent: HTMLElement): void { parent.append(this.element); }
    onData(): { dispose(): void } { return { dispose() {} }; }
    onResize(): { dispose(): void } { return { dispose() {} }; }
    attachCustomKeyEventHandler(): void {}
    hasSelection(): boolean { return false; }
    getSelection(): string { return ''; }
    clearSelection(): void {}
    clear(): void {}
    write(): void {}
    writeln(): void {}
    focus(): void {}
    refresh(): void {}
    scrollToBottom(): void {}
    scrollToLine(): void {}
    dispose(): void { this.element.remove(); }
  }
  return { Terminal: MockTerminal };
});
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit(): void {} } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class { dispose(): void {} } }));
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    onContextLoss(): void {}
    dispose(): void {}
  },
}));
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock('@moonshot-ai/app-core/composables', () => ({
  useIsDark: () => {
    mocks.isDark ??= ref(false);
    return mocks.isDark;
  },
  useFontPrefs: () => ({ fontPrefs: ref({}) }),
  effectiveFontPrefs: () => ({ families: [], size: 13 }),
  quoteFontFamily: (family: string) => family,
}));
vi.mock('@moonshot-ai/app-core/lib', () => ({
  copyTextToClipboard: vi.fn(),
}));
vi.mock('@moonshot-ai/app-components', () => ({
  SelectionActionBubble: { template: '<div />' },
}));
vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({
    open: ref(true),
    tabs: ref([{ id: 'tab-theme-1', status: 'running', exitCode: null }]),
    panelTabOf: () => undefined,
    write: vi.fn(),
    resize: vi.fn(),
    onOutput: () => () => {},
    onExit: () => () => {},
    consumeBacklog: () => '',
  }),
}));
vi.mock('../../src/renderer/composables/useTerminalSelectionQuote', () => ({
  useTerminalSelectionQuote: () => ({
    anchor: ref(null),
    attach: vi.fn(),
    detach: vi.fn(),
    dismiss: vi.fn(),
    onHostPointerdown: vi.fn(),
    onHostMouseup: vi.fn(),
    onBubbleAction: vi.fn(),
    onBubbleClose: vi.fn(),
  }),
}));
vi.mock('../../src/renderer/composables/useTerminalScreenReader', () => ({
  useTerminalScreenReader: () => ({ terminalScreenReader: ref(false) }),
}));
vi.mock('../../src/renderer/composables/useShortcuts', () => ({
  isTerminalClearChord: () => false,
  isTerminalCopyChord: () => false,
  matchShortcutAction: () => null,
  terminalPassesChordToPty: () => false,
}));

import TerminalView from '../../src/renderer/components/terminal/TerminalView.vue';

const OPAQUE_HEX = /^#[\da-f]{6}$/i;
const styleCss = readFileSync(resolve(import.meta.dirname, '../../../../packages/app-ui/src/style.css'), 'utf8');

function extractProps(pattern: RegExp): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (const block of styleCss.matchAll(pattern)) {
    for (const prop of block[1]!.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      entries.push([prop[1]!, prop[2]!.trim()]);
    }
  }
  return entries;
}

const lightVars = extractProps(/:root\s*\{([^}]*)\}/g);
const darkVars = extractProps(/html\[data-color-scheme="dark"\]\s*\{([^}]*)\}/g);

function applyRootVars(entries: Array<[string, string]>): void {
  document.documentElement.removeAttribute('style');
  for (const [key, value] of entries) {
    document.documentElement.style.setProperty(key, value);
  }
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return r! * 0.2126 + g! * 0.7152 + b! * 0.0722;
}

function contrastRatio(a: string, b: string): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

let app: App | undefined;
let host: HTMLDivElement | undefined;
const originalResizeObserver = globalThis.ResizeObserver;

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  mocks.createdOptions.length = 0;
  mocks.instances.length = 0;
  if (mocks.isDark) mocks.isDark.value = false;
  document.documentElement.removeAttribute('style');
  globalThis.ResizeObserver = originalResizeObserver;
});

describe('TerminalView xterm theme configuration', () => {
  it('initializes xterm with minimumContrastRatio 4.5, readable light 16-color ANSI palette, and updates to dark palette on theme switch', async () => {
    globalThis.ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
    applyRootVars(lightVars);
    mocks.isDark = ref(false);
    host = document.createElement('div');
    document.body.append(host);
    app = createApp({
      render: () => h(TerminalView, { tabId: 'tab-theme-1', active: true }),
    });
    app.mount(host);
    await vi.waitFor(() => {
      expect(mocks.createdOptions).toHaveLength(1);
    });
    const init = mocks.createdOptions[0]!;
    expect(init.minimumContrastRatio).toBe(TERMINAL_MINIMUM_CONTRAST_RATIO);

    const lightTheme = init.theme;
    expect(lightTheme?.background).toBe('#ffffff');
    for (const slot of TERMINAL_ANSI_SLOTS) {
      const value = lightTheme?.[slot];
      expect(value, `light theme missing ${slot}`).toMatch(OPAQUE_HEX);
      expect(contrastRatio(value!, '#ffffff'), `light ${slot} (${value})`).toBeGreaterThanOrEqual(4.5);
    }

    applyRootVars(darkVars);
    mocks.isDark.value = true;
    await nextTick();

    const assignments = mocks.instances[0]!.themeAssignments;
    expect(assignments.length).toBeGreaterThanOrEqual(1);
    const darkTheme = assignments.at(-1)!;
    expect(darkTheme.background).toBe('#121212');
    for (const slot of TERMINAL_ANSI_SLOTS) {
      const value = darkTheme[slot];
      expect(value, `dark theme missing ${slot}`).toMatch(OPAQUE_HEX);
    }
    for (const slot of TERMINAL_ANSI_SLOTS.filter((name) => name !== 'black')) {
      const value = darkTheme[slot]!;
      expect(contrastRatio(value, '#121212'), `dark ${slot} (${value})`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
