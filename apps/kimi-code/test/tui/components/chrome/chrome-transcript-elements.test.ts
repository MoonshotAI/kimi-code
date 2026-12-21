import { stripVTControlCharacters } from 'node:util';

import {
  resetCapabilitiesCache,
  setCapabilities,
  TuiDomScreen,
  visibleWidth,
  VStack,
  type Component,
} from '@moonshot-ai/pi-tui';
import {
  AnsiComponentElement,
  Box,
  DOM_ELEMENT,
  Span,
  TextBlock,
  type Element,
} from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BannerComponent } from '#/tui/components/chrome/banner';
import { DeviceCodeBoxComponent } from '#/tui/components/chrome/device-code-box';
import { WelcomeComponent } from '#/tui/components/chrome/welcome';
import { setRainbowDance, type RainbowDanceController } from '#/tui/easter-eggs/dance';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import type { AppState, BannerState } from '#/tui/types';
import { hasLayoutWidth } from '#/tui/utils/component-capabilities';
import { openUrl } from '#/utils/open-url';

import { enableOsc22CursorCapture, parityAppState } from '../../../helpers/element-parity';

const copiedTexts = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copiedTexts.push(text);
    return 'native' as const;
  },
}));

vi.mock('#/utils/open-url', () => ({
  openUrl: vi.fn(),
}));

const activeScreens: TuiDomScreen[] = [];
let savedChalkLevel = chalk.level;

beforeEach(() => {
  savedChalkLevel = chalk.level;
  chalk.level = 3;
  setCapabilities({ images: null, trueColor: true, hyperlinks: true });
});

afterEach(() => {
  for (const screen of activeScreens.splice(0)) screen.stop();
  copiedTexts.length = 0;
  vi.mocked(openUrl).mockClear();
  setRainbowDance(undefined);
  vi.unstubAllEnvs();
  resetCapabilitiesCache();
  chalk.level = savedChalkLevel;
  currentTheme.setPalette(darkColors);
});

function hasAnsiElement(root: Element): boolean {
  if (root instanceof AnsiComponentElement) return true;
  return root.children.some(hasAnsiElement);
}

function findSpans(root: Element): Span[] {
  const out: Span[] = [];
  const visit = (node: Element): void => {
    if (node instanceof Span) {
      out.push(node);
      for (const child of node.children) visit(child);
      return;
    }
    if (node instanceof TextBlock) {
      for (const child of node.children) visit(child);
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(root);
  return out;
}

function sgrMouse(code: number, x: number, y: number, final: 'M' | 'm' = 'M'): string {
  return `\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`;
}

function locateText(vt: VirtualTerminal, needle: string): { readonly x: number; readonly y: number } {
  const rows = vt.getViewport();
  for (let y = 0; y < rows.length; y += 1) {
    const x = rows[y]!.indexOf(needle);
    if (x >= 0) return { x, y };
  }
  throw new Error(`Could not find "${needle}" in viewport:\n${rows.join('\n')}`);
}

async function mountChrome(component: Component, width = 80, height = 22) {
  if (hasLayoutWidth(component)) component.setLayoutWidth(width);
  const vt = new VirtualTerminal(width, height, { matchVisibleWidth: true });
  const getCursors = enableOsc22CursorCapture(vt);
  const copied: string[] = [];
  const screen = new TuiDomScreen(vt, {
    colorMode: 'truecolor',
    openUrl,
    copyOnSelect: true,
    copySelection: async (text) => {
      copied.push(text);
      copiedTexts.push(text);
      return true;
    },
  });
  activeScreens.push(screen);
  screen.document.theme = documentTheme(currentTheme.palette);
  screen.setLayoutRoot(new VStack([{ component, basis: 'auto' }]));
  screen.start();
  vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
  vt.sendInput('\u001B[?1;2c');
  await Promise.resolve();
  await Promise.resolve();
  screen.renderNow();
  await vt.flush();
  return { vt, screen, copied, getCursors };
}

async function dragCopyAll(
  vt: VirtualTerminal,
  screen: TuiDomScreen,
  copied: readonly string[],
  endRow: number,
  endCol: number,
): Promise<string> {
  const before = copied.length;
  vt.sendInput(sgrMouse(0, 0, 0, 'M'));
  vt.sendInput(sgrMouse(32, endCol, endRow, 'M'));
  vt.sendInput(sgrMouse(0, endCol, endRow, 'm'));
  screen.renderNow();
  await vt.flush();
  await vi.waitFor(() => expect(copied.length).toBeGreaterThan(before));
  return copied.at(-1) ?? '';
}

function makeBanner(overrides: Partial<BannerState> = {}): BannerState {
  return {
    key: 'dom-banner',
    tag: 'Update available:',
    mainText: 'VirtualList transcript engine is ready for long sessions.',
    subText: 'Run /help to view keyboard shortcuts.',
    display: 'always',
    ...overrides,
  };
}

describe('BannerComponent, WelcomeComponent, and DeviceCodeBoxComponent DOM elements', () => {
  it('switches BannerComponent between inline row and stacked column at width - tagWidth < 16 and copies without star or leading spaces', async () => {
    const banner = new BannerComponent(makeBanner());
    const wide = await mountChrome(banner, 80, 10);
    expect(banner[DOM_ELEMENT]()).toBeInstanceOf(Box);
    expect(hasAnsiElement(wide.screen.document.root)).toBe(false);

    const wideRows = wide.vt.getViewport();
    expect(wideRows[0]).toContain('✦ Update available: VirtualList transcript engine');
    expect(wideRows[1]?.startsWith('  Run /help')).toBe(true);

    const copiedWide = await dragCopyAll(wide.vt, wide.screen, wide.copied, 5, 79);
    expect(copiedWide).toContain('VirtualList transcript engine is ready for long sessions.');
    expect(copiedWide).toContain('Run /help to view keyboard shortcuts.');
    expect(copiedWide).not.toContain('✦');
    expect(
      copiedWide
        .split('\n')
        .filter((line) => line.length > 0)
        .some((line) => line.startsWith(' ')),
    ).toBe(false);
    wide.screen.stop();

    const stackedHarness = await mountChrome(banner, 32, 12);
    const stackedRows = stackedHarness.vt.getViewport();
    expect(stackedRows[0]?.trimEnd()).toBe('✦ Update available:');
    expect(stackedRows[1]?.startsWith('  VirtualList')).toBe(true);
    for (const row of stackedRows) {
      expect(visibleWidth(row.trimEnd())).toBeLessThanOrEqual(32);
    }

    banner.setLayoutWidth(20);
    stackedHarness.vt.resize(20, 14);
    stackedHarness.screen.renderNow();
    await stackedHarness.vt.flush();
    for (const row of stackedHarness.vt.getViewport()) {
      expect(visibleWidth(row.trimEnd())).toBeLessThanOrEqual(20);
    }
  });

  it('renders WelcomeComponent rounded card at 80/40, falls back borderless below 24, syncs AppState and rainbow dance, and excludes ASCII Logo and border from copy', async () => {
    const state: AppState = {
      ...parityAppState(),
      workDir: '/workspace/kimi-code',
      sessionId: 'ses-dom-99',
      model: 'kimi-k2',
      version: '2.10.2',
      mcpServersSummary: '2 connected',
    };
    const welcome = new WelcomeComponent(state);
    const harness = await mountChrome(welcome, 80, 18);

    const rootBox = welcome[DOM_ELEMENT]();
    expect(rootBox).toBeInstanceOf(Box);
    expect(hasAnsiElement(harness.screen.document.root)).toBe(false);

    const wideText = harness.vt.getViewport().join('\n');
    expect(wideText).toContain('╭');
    expect(wideText).toContain('▐█▛█▛█▌');
    expect(wideText).toContain('Directory: /workspace/kimi-code');
    expect(wideText).toContain('Session:   ses-dom-99');
    expect(wideText).toContain('MCP:       2 connected');

    const copied = await dragCopyAll(harness.vt, harness.screen, harness.copied, 14, 79);
    expect(copied).toContain('Directory: /workspace/kimi-code');
    expect(copied).toContain('Session:   ses-dom-99');
    expect(copied).toContain('Model:     kimi-k2');
    expect(copied).not.toContain('▐█▛█▛█▌');
    expect(copied).not.toContain('▐█████▌');
    expect(copied).not.toContain('╭');
    expect(copied).not.toContain('│');
    expect(copied).not.toContain('╰');

    const dance: RainbowDanceController = {
      colored: true,
      phase: 2,
      start: () => {},
      stop: () => {},
      dispose: () => {},
    };
    setRainbowDance(dance);
    state.model = 'kimi-k3-preview';
    state.mcpServersSummary = null;
    welcome.invalidate();
    harness.screen.renderNow();
    await harness.vt.flush();

    expect(welcome[DOM_ELEMENT]()).toBe(rootBox);
    const updatedText = harness.vt.getViewport().join('\n');
    expect(updatedText).toContain('Model:     kimi-k3-preview');
    expect(updatedText).not.toContain('MCP:');
    const logoPos = locateText(harness.vt, '▐█▛█▛█▌');
    expect(harness.vt.getCell(logoPos.x, logoPos.y).fg).not.toBe(
      harness.vt.getCell(logoPos.x + 1, logoPos.y).fg,
    );

    welcome.setLayoutWidth(40);
    harness.vt.resize(40, 18);
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(harness.vt.getViewport().join('\n')).toContain('╭');
    for (const row of harness.vt.getViewport()) {
      expect(visibleWidth(row.trimEnd())).toBeLessThanOrEqual(40);
    }

    welcome.setLayoutWidth(20);
    harness.vt.resize(20, 12);
    harness.screen.renderNow();
    await harness.vt.flush();
    const narrowText = harness.vt.getViewport().join('\n');
    expect(narrowText).not.toContain('╭');
    expect(narrowText).not.toContain('▐█▛█▛█▌');
    expect(narrowText).toContain('Welcome to Kimi');
    for (const row of harness.vt.getViewport()) {
      expect(visibleWidth(row.trimEnd())).toBeLessThanOrEqual(20);
    }
  });

  it('exposes clickable OAuth Span.href with pointer cursor and hover background on DeviceCodeBoxComponent and copies cleanly without border', async () => {
    const oauthUrl = 'https://www.kimi.com/code/authorize_device?user_code=ABCD-1234';
    const deviceBox = new DeviceCodeBoxComponent({
      title: 'Sign in to Kimi Code',
      url: oauthUrl,
      code: 'ABCD-1234',
      hint: 'Press Ctrl-C to cancel',
    });

    const harness = await mountChrome(deviceBox, 80, 18);
    expect(hasAnsiElement(harness.screen.document.root)).toBe(false);

    const urlSpan = findSpans(deviceBox[DOM_ELEMENT]()).find((span) => span.textContent === oauthUrl);
    expect(urlSpan?.href).toBe(oauthUrl);

    const urlPos = locateText(harness.vt, 'https://www.kimi.com');
    const restCell = harness.vt.getCell(urlPos.x + 3, urlPos.y);
    expect(urlSpan?.style.underline).toBeUndefined();

    harness.vt.sendInput(sgrMouse(35, urlPos.x + 3, urlPos.y, 'M'));
    harness.screen.renderNow();
    await harness.vt.flush();
    const hoverCell = harness.vt.getCell(urlPos.x + 3, urlPos.y);
    expect(urlSpan?.style.underline).toBe(true);
    expect(hoverCell.bg).not.toBe(restCell.bg);
    expect(harness.getCursors().at(-1)).toBe('pointer');

    harness.vt.sendInput(sgrMouse(0, urlPos.x + 3, urlPos.y, 'M'));
    harness.vt.sendInput(sgrMouse(0, urlPos.x + 3, urlPos.y, 'm'));
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(vi.mocked(openUrl)).toHaveBeenCalledWith(oauthUrl);

    for (const width of [80, 40, 20]) {
      deviceBox.setLayoutWidth(width);
      harness.vt.resize(width, 18);
      harness.screen.renderNow();
      await harness.vt.flush();
      const expectedRows = deviceBox
        .render(width)
        .map((line) => stripVTControlCharacters(line).trimEnd());
      const actualRows = harness.vt
        .getViewport()
        .slice(0, expectedRows.length)
        .map((line) => line.trimEnd());
      expect(actualRows, `DeviceCodeBox parity at width ${String(width)}`).toEqual(expectedRows);
      for (const row of harness.vt.getViewport()) {
        expect(visibleWidth(row.trimEnd())).toBeLessThanOrEqual(width);
      }
    }

    deviceBox.setLayoutWidth(3);
    harness.vt.resize(3, 18);
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(harness.vt.getViewport().join('\n')).not.toContain('╭');
    for (const row of harness.vt.getViewport()) {
      expect(visibleWidth(row.trimEnd())).toBeLessThanOrEqual(3);
    }

    deviceBox.setLayoutWidth(80);
    harness.vt.resize(80, 18);
    harness.screen.renderNow();
    await harness.vt.flush();
    const copied = await dragCopyAll(harness.vt, harness.screen, harness.copied, 15, 79);
    expect(copied).toContain(oauthUrl);
    expect(copied).toContain('Verification code:  ABCD-1234');
    expect(copied).not.toContain('╭');
    expect(copied).not.toContain('│');
    expect(copied).not.toContain('╰');

    currentTheme.setPalette(lightColors);
    harness.screen.document.theme = documentTheme(currentTheme.palette);
    harness.screen.renderNow();
    await harness.vt.flush();
    expect(deviceBox[DOM_ELEMENT]().isConnected).toBe(true);
  });
});
