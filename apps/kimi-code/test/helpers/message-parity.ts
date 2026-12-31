import { getCapabilities, resetCapabilitiesCache, setCapabilities, type Component, type Terminal } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { expect, vi } from 'vitest';

import { createTUIState } from '#/tui/kimi-tui';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';

import { parityAppState, screenCells, settle, type Screen } from './element-parity';

interface Look {
  readonly width: number;
  readonly theme: 'dark' | 'light';
  readonly trueColor: boolean;
}

const PALETTES = { dark: darkColors, light: lightColors };
const RESIZED_COLUMNS = 57;
const LOOKS: readonly Look[] = [
  { width: 120, theme: 'dark', trueColor: true },
  { width: 80, theme: 'light', trueColor: true },
  { width: 80, theme: 'dark', trueColor: false },
  { width: 44, theme: 'dark', trueColor: true },
];

export interface MessageOptions {
  readonly width?: number;
  readonly height?: number;
}

export function asLines(message: Component): Component {
  return new Proxy(message, {
    has: (target, key) => key !== DOM_ELEMENT && Reflect.has(target, key),
    get: (target, key) => {
      if (key === DOM_ELEMENT) return undefined;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export async function showMessages(messages: readonly Component[], options: MessageOptions = {}): Promise<Screen> {
  const state = createTUIState({
    initialAppState: parityAppState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  const vt = new VirtualTerminal(options.width ?? 80, options.height ?? 40);
  (state.ui as { terminal: Terminal }).terminal = vt;
  for (const message of messages) state.transcriptContainer.addChild(message);
  state.ui.start();
  const screen = { state, vt };
  await settle(screen);
  return screen;
}

export async function withMessages(
  messages: readonly Component[],
  run: (screen: Screen) => void | Promise<void>,
  options?: MessageOptions,
): Promise<void> {
  const screen = await showMessages(messages, options);
  try {
    await run(screen);
  } finally {
    screen.state.ui.stop();
  }
}

export async function withLook({ theme, trueColor }: Omit<Look, 'width'>, run: () => Promise<void>): Promise<void> {
  const previousPalette = currentTheme.palette;
  const previousLevel = chalk.level;
  currentTheme.setPalette(PALETTES[theme]);
  chalk.level = trueColor ? 3 : 2;
  setCapabilities({ ...getCapabilities(), trueColor, hyperlinks: true });
  try {
    await run();
  } finally {
    currentTheme.setPalette(previousPalette);
    chalk.level = previousLevel;
    resetCapabilitiesCache();
  }
}

export function textRows({ vt }: Screen): string[] {
  return vt.getViewport().map((row) => row.trimEnd());
}

export async function expectMessagesDrawnAsLines<T extends Component>(
  make: () => readonly T[],
  steps: Readonly<Record<string, (messages: readonly T[]) => void>> = {},
  minWidth = 0,
): Promise<void> {
  if (!vi.isFakeTimers()) throw new Error("Freeze the clock with vi.useFakeTimers({ toFake: ['Date'] }) first.");
  for (const look of LOOKS.filter(({ width }) => width >= minWidth)) {
    await withLook(look, async () => {
      const { width, theme, trueColor } = look;
      const lines = make();
      const elements = make();
      const height = 60 + lines.reduce((rows, message) => rows + message.render(width).length, 0);
      await withMessages(
        lines.map(asLines),
        (before) =>
          withMessages(
            elements,
            async (after) => {
              const both = (change: (screen: Screen) => void): void => {
                change(before);
                change(after);
              };
              const expectSame = async (when: string): Promise<void> => {
                both(({ state }) => {
                  state.ui.requestRender();
                });
                await Promise.all([settle(before), settle(after)]);
                const where = `${when}, ${String(width)} columns, ${theme} theme, ${trueColor ? 'true color' : '256 colors'}`;
                expect(textRows(after), where).toEqual(textRows(before));
                expect(screenCells(after.vt), where).toEqual(screenCells(before.vt));
              };
              await expectSame('at first');
              for (const [name, step] of Object.entries(steps)) {
                step(lines);
                step(elements);
                await expectSame(name);
              }
              currentTheme.setPalette(PALETTES[theme === 'dark' ? 'light' : 'dark']);
              both(({ state }) => {
                state.transcriptContainer.invalidate();
              });
              await expectSame('after a theme switch');
              both(({ vt }) => {
                vt.resize(Math.max(RESIZED_COLUMNS, minWidth), height);
              });
              await expectSame('after a resize');
            },
            { width, height },
          ),
        { width, height },
      );
    });
  }
}

export async function findOnScreen(screen: Screen, query: string): Promise<string> {
  screen.vt.sendInput('\u0006');
  await settle(screen);
  screen.vt.sendInput(query);
  await settle(screen);
  const found = screen.vt.getViewport().map((row) => /\d+\/\d+/.exec(row)?.[0]).find((count) => count !== undefined);
  screen.vt.sendInput('\u001B');
  await settle(screen);
  return found ?? 'no search box';
}
