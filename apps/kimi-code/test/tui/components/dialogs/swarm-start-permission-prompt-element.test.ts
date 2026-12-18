import { TuiDomScreen } from '@moonshot-ai/pi-tui';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands/dispatch';
import { handleSwarmCommand } from '#/tui/commands/index';
import type { DockPart } from '#/tui/components/chrome/dock-section';
import {
  SwarmStartPermissionPromptComponent,
  type SwarmStartPermissionChoice,
  type SwarmStartPermissionPromptOptions,
} from '#/tui/components/dialogs/swarm-start-permission-prompt';
import { DOCK_APPROVAL_ROWS } from '#/tui/constant/rendering';
import { currentTheme } from '#/tui/theme';
import { darkColors } from '#/tui/theme/colors';

import {
  click,
  elementTexts,
  expectDrawnByElements,
  expectSameBothWays,
  key,
  pastClickGuard,
  pointer,
  settle,
  showOnDomHost,
  type Screen,
  type Shown,
} from '../../../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const UP = '\u001B[A';
const DOWN = '\u001B[B';
const WIDE = { width: 80 };
const TITLE = 'Start a swarm task with approvals on?';
const HINT = '↑↓ navigate · Enter select · Esc cancel';

class LineSwarmPrompt extends SwarmStartPermissionPromptComponent {
  protected override partElement(_part: DockPart): undefined {
    return undefined;
  }
}

function dockedOptions(
  onSelect: (choice: SwarmStartPermissionChoice) => void = vi.fn(),
): SwarmStartPermissionPromptOptions {
  return { onSelect, onCancel: vi.fn(), layout: { maxBodyRows: DOCK_APPROVAL_ROWS } };
}

async function promptOfSwarmCommand(ui: unknown): Promise<Shown> {
  const mounted: Shown[] = [];
  const host = {
    session: {},
    state: { appState: { model: 'kimi-model', permissionMode: 'manual', swarmMode: false }, ui },
    mountEditorReplacement: (panel: Shown) => mounted.push(panel),
  } as unknown as SlashCommandHost;
  await handleSwarmCommand(host, 'Ship feature X');
  return mounted[0]!;
}

function rowIndex(screen: Screen, text: string): number {
  return screen.vt.getViewport().findIndex((row) => row.includes(text));
}

function rowOf(screen: Screen, text: string): string {
  return screen.vt.getViewport()[rowIndex(screen, text)]!.trimEnd();
}

function textStart(screen: Screen, text: string): [number, number] {
  const y = rowIndex(screen, text);
  return [screen.vt.getViewport()[y]!.indexOf(text), y];
}

function textEnd(screen: Screen, text: string): [number, number] {
  const [x, y] = textStart(screen, text);
  return [x + text.length - 1, y];
}

async function drag(screen: Screen, from: readonly [number, number], to: readonly [number, number]): Promise<void> {
  const copied = copies.length;
  screen.vt.sendInput(`\u001B[<0;${String(from[0] + 1)};${String(from[1] + 1)}M`);
  screen.vt.sendInput(`\u001B[<32;${String(to[0] + 1)};${String(to[1] + 1)}M`);
  screen.vt.sendInput(`\u001B[<0;${String(to[0] + 1)};${String(to[1] + 1)}m`);
  for (let frame = 0; frame < 20 && copies.length === copied; frame++) await screen.vt.waitForRender();
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('SwarmStartPermissionPromptComponent on the new host', () => {
  it('is docked by /swarm like the /goal prompt, with the description of the choice under the options and the hint at the bottom', async () => {
    const panel = await promptOfSwarmCommand(new TuiDomScreen(new VirtualTerminal(80, 34)));
    const screen = await showOnDomHost(panel, WIDE);
    try {
      const options = rowIndex(screen, 'Start in Always Ask');
      expect(rowIndex(screen, 'Best for swarm tasks.')).toBeGreaterThan(options);
      expect(rowIndex(screen, 'Keep approvals on. Kimi Code may stop')).toBe(-1);
      expect(rowIndex(screen, HINT)).toBeGreaterThan(options);
      expect(elementTexts(screen)).toContain(TITLE);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('draws its head and foot as elements, as the docked lines did while the choice moves', async () => {
    await expectDrawnByElements(new SwarmStartPermissionPromptComponent(dockedOptions()), [TITLE, HINT], WIDE);
    const picked = await expectSameBothWays<SwarmStartPermissionChoice>(
      (record, linesOnly) =>
        linesOnly ? new LineSwarmPrompt(dockedOptions(record)) : new SwarmStartPermissionPromptComponent(dockedOptions(record)),
      [key(DOWN), key(DOWN), key(UP), key('\r')],
      WIDE,
    );
    expect(picked).toEqual(['yolo']);
  });

  it('moves the choice and its description to the option under the pointer, and picks it on a click', async () => {
    const onSelect = vi.fn();
    const screen = await showOnDomHost(new SwarmStartPermissionPromptComponent(dockedOptions(onSelect)), WIDE);
    try {
      pointer(35, 'Start in Always Ask')(screen);
      await settle(screen);
      expect(rowOf(screen, 'Start in Always Ask')).toBe('   ❯ Start in Always Ask');
      expect(rowIndex(screen, 'Keep approvals on. Kimi Code may stop and wait for you')).toBeGreaterThan(0);
      expect(rowIndex(screen, 'Best for swarm tasks.')).toBe(-1);
      pastClickGuard(screen);
      click('Start in Always Ask')(screen);
      await settle(screen);
      expect(onSelect).toHaveBeenCalledExactlyOnceWith('manual');
    } finally {
      screen.state.ui.stop();
    }
  });

  it('copies its title, options, description and hint without the pointer or the indentation', async () => {
    const screen = await showOnDomHost(new SwarmStartPermissionPromptComponent(dockedOptions()), WIDE);
    try {
      await drag(screen, textStart(screen, TITLE), textEnd(screen, TITLE));
      await drag(screen, textEnd(screen, 'Esc cancel'), [0, rowIndex(screen, 'Switch to Never Ask and start') - 1]);
      expect(copies).toEqual([
        TITLE,
        [
          'Switch to Never Ask and start',
          'Switch to Ask When Needed and start',
          'Start in Always Ask',
          '',
          'Best for swarm tasks. Tools are approved automatically and questions are',
          'skipped; only plans in Plan mode wait for your review.',
          '',
          HINT,
        ].join('\n'),
      ]);
    } finally {
      screen.state.ui.stop();
    }
  });
});
