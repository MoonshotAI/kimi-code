import {
  getCapabilities,
  resetCapabilitiesCache,
  setCapabilities,
  type Component,
  type Terminal,
} from '@moonshot-ai/pi-tui';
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
const HIDDEN_FROM_LINES: readonly PropertyKey[] = [DOM_ELEMENT, 'setLayoutWidth', 'syncAfterLayout'];
const LOOKS: readonly Look[] = [
  { width: 120, theme: 'dark', trueColor: true },
  { width: 80, theme: 'light', trueColor: true },
  { width: 80, theme: 'dark', trueColor: false },
  { width: 44, theme: 'dark', trueColor: true },
];

export interface MessageScreen extends Screen {
  readonly messages: readonly Component[];
}

function asLines(message: Component): Component {
  const isHidden = (key: PropertyKey): boolean => HIDDEN_FROM_LINES.includes(key);
  return new Proxy(message, {
    has: (target, key) => !isHidden(key) && Reflect.has(target, key),
    get: (target, key) => {
      if (isHidden(key)) return undefined;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export async function showMessages(
  messages: readonly Component[],
  options: { readonly width?: number; readonly height?: number } = {},
): Promise<MessageScreen> {
  const state = createTUIState({
    initialAppState: parityAppState(),
    startup: { continueLast: false, yolo: false, auto: false, plan: false },
    tuiDom: true,
  });
  const vt = new VirtualTerminal(options.width ?? 80, options.height ?? 40);
  (state.ui as { terminal: Terminal }).terminal = vt;
  for (const message of messages) state.transcriptContainer.addChild(message);
  state.ui.start();
  const screen = { state, vt, messages };
  await settle(screen);
  return screen;
}

export async function withMessages(
  messages: readonly Component[],
  run: (screen: MessageScreen) => void | Promise<void>,
  options?: { readonly width?: number; readonly height?: number },
): Promise<void> {
  const screen = await showMessages(messages, options);
  try {
    await run(screen);
  } finally {
    screen.state.ui.stop();
    for (const message of messages) (message as { dispose?: () => void }).dispose?.();
  }
}

async function withLook({ theme, trueColor }: Omit<Look, 'width'>, run: () => Promise<void>): Promise<void> {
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

async function withFrozenClock(run: () => Promise<void>): Promise<void> {
  if (vi.isFakeTimers()) return run();
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    await run();
  } finally {
    vi.useRealTimers();
  }
}

export function inTrueColor(run: () => Promise<void>): Promise<void> {
  return withLook({ theme: 'dark', trueColor: true }, run);
}

function textRows({ vt }: Screen): string[] {
  return vt.getViewport().map((row) => row.trimEnd());
}

export function expectMessagesDrawnAsLines<T extends Component>(
  make: () => readonly T[],
  steps: Readonly<Record<string, (messages: readonly T[]) => void>> = {},
): Promise<void> {
  return withFrozenClock(() => compareInEveryLook(make, steps));
}

async function compareInEveryLook<T extends Component>(
  make: () => readonly T[],
  steps: Readonly<Record<string, (messages: readonly T[]) => void>>,
): Promise<void> {
  for (const look of LOOKS) {
    await withLook(look, async () => {
      const { width, theme, trueColor } = look;
      const lines = make();
      const elements = make();
      const height = 60 + lines.reduce((rows, message) => rows + message.render(width).length, 0);
      const compare = async (before: MessageScreen, after: MessageScreen): Promise<void> => {
        const both = (change: (screen: MessageScreen) => void): void => {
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
          vt.resize(RESIZED_COLUMNS, height);
        });
        await expectSame('after a resize');
      };
      await withMessages(
        lines.map(asLines),
        (before) => withMessages(elements, (after) => compare(before, after), { width, height }),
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
