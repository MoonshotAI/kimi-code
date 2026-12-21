import type { Component, Focusable, TuiMouseEvent } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ElementButtons } from '#/tui/components/dialogs/element-button';
import { ReportDialog } from '#/tui/components/dialogs/report-dialog';

import {
  enableOsc22CursorCapture,
  settle,
  showOnDomHost,
  type Screen,
} from '../../../helpers/element-parity';

class ButtonRow implements Component, Focusable {
  focused = false;
  readonly acted: string[] = [];
  readonly buttons = new ElementButtons();
  private readonly root = new Box();

  constructor(private readonly labels: readonly string[]) {
    Object.assign(this.root.style, { flexDirection: 'row', gap: 2 });
    for (const label of labels) {
      const block = new TextBlock(` ${label} `);
      block.style.color = themeColor('text');
      this.root.append(block);
      this.buttons.set(label, block, () => {
        this.acted.push(label);
      });
    }
  }

  render(): string[] {
    return [this.labels.map((label) => ` ${label} `).join('  ')];
  }

  invalidate(): void {}

  handleMouse(event: TuiMouseEvent) {
    return this.buttons.handleMouse(event);
  }

  [DOM_ELEMENT](): Box {
    return this.root;
  }
}

type Gesture = readonly [code: number, final: 'M' | 'm', at: 'on' | 'off'];

const DEFAULT_BACKGROUND = '0:-1';
const MOVE = 35;
const PRESS = 0;
const DRAG = 32;

const ENTER_PRESS_LEAVE_RETURN_RELEASE: readonly Gesture[] = [
  [MOVE, 'M', 'on'],
  [PRESS, 'M', 'on'],
  [DRAG, 'M', 'off'],
  [DRAG, 'M', 'on'],
  [PRESS, 'm', 'on'],
  [MOVE, 'M', 'off'],
  [MOVE, 'M', 'on'],
  [PRESS, 'M', 'on'],
  [DRAG, 'M', 'off'],
  [PRESS, 'm', 'off'],
  [MOVE, 'M', 'on'],
  [PRESS, 'M', 'on'],
  [PRESS, 'm', 'on'],
];

function find(screen: Screen, text: string): { x: number; y: number } {
  const rows = screen.vt.getViewport();
  const y = rows.findIndex((row) => row.includes(text));
  if (y < 0) throw new Error(`no "${text}" on the screen:\n${rows.join('\n')}`);
  return { x: rows[y]!.indexOf(text), y };
}

function send(screen: Screen, code: number, final: 'M' | 'm', { x, y }: { x: number; y: number }): void {
  screen.vt.sendInput(`\u001B[<${String(code)};${String(x + 1)};${String(y + 1)}${final}`);
}

function background(screen: Screen, { x, y }: { x: number; y: number }): string {
  const cell = screen.vt.getCell(x, y);
  return `${String(cell.bgMode)}:${String(cell.bg)}`;
}

async function knowBackground(screen: Screen): Promise<void> {
  screen.vt.sendInput('\u001B]11;rgb:1818/1818/1818\u0007');
  screen.vt.sendInput('\u001B[?1;2c');
  await settle(screen);
}

async function play(
  screen: Screen,
  on: { x: number; y: number },
  off: { x: number; y: number },
  gestures: readonly Gesture[],
): Promise<string[]> {
  const looks: string[] = [];
  for (const [code, final, at] of gestures) {
    send(screen, code, final, at === 'on' ? on : off);
    await settle(screen);
    looks.push(background(screen, on));
  }
  return looks;
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  vi.useRealTimers();
  chalk.level = chalkLevel;
});

describe('ElementButtons', () => {
  it('looks and acts like the report dialog action button: 8% on hover, 14% while pressed, acts on a release inside', async () => {
    const row = new ButtonRow(['Apply']);
    const screen = await showOnDomHost(row, { width: 80 });
    try {
      await knowBackground(screen);
      const ran: string[] = [];
      const dialog = new ReportDialog(screen.state.ui as never, screen.state, 'Report');
      const page = new TextBlock(Array.from({ length: 6 }, (_, line) => `report line ${String(line)}`).join('\n'));
      dialog.show([[page]]);
      dialog.setAction({ label: 'reload', run: () => ran.push('reload') });
      dialog.open();
      await settle(screen);
      const action = find(screen, 'R reload');
      const inDialog = find(screen, 'report line 2');
      const dialogLooks = await play(screen, action, inDialog, ENTER_PRESS_LEAVE_RETURN_RELEASE);
      dialog.close();
      await settle(screen);

      const button = find(screen, ' Apply ');
      const onButton = { x: button.x + 1, y: button.y };
      const offButton = { x: button.x + 12, y: button.y };
      const rowLooks = await play(screen, onButton, offButton, ENTER_PRESS_LEAVE_RETURN_RELEASE);

      const [hovered, pressed, idle] = dialogLooks;
      expect(new Set([hovered, pressed, idle]).size).toBe(3);
      expect(idle).toBe(DEFAULT_BACKGROUND);
      expect(dialogLooks).toEqual([
        hovered, pressed, idle, hovered, hovered, idle, hovered, pressed, idle, idle, hovered, pressed, hovered,
      ]);
      expect(rowLooks).toEqual(dialogLooks);
      expect(ran).toEqual(['reload', 'reload']);
      expect(row.acted).toEqual(['Apply', 'Apply']);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('acts on neither button when the press and the release are on different ones', async () => {
    const row = new ButtonRow(['One', 'Two']);
    const screen = await showOnDomHost(row, { width: 80 });
    try {
      await knowBackground(screen);
      const one = find(screen, ' One ');
      const two = find(screen, ' Two ');
      send(screen, PRESS, 'M', { x: one.x + 1, y: one.y });
      send(screen, DRAG, 'M', { x: two.x + 1, y: two.y });
      send(screen, PRESS, 'm', { x: two.x + 1, y: two.y });
      await settle(screen);
      expect(row.acted).toEqual([]);
      expect(background(screen, { x: one.x + 1, y: one.y })).toBe(DEFAULT_BACKGROUND);
      expect(background(screen, { x: two.x + 1, y: two.y })).not.toBe(DEFAULT_BACKGROUND);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('paints no background while the terminal background is unknown', async () => {
    const row = new ButtonRow(['Apply']);
    const screen = await showOnDomHost(row, { width: 80 });
    try {
      const button = find(screen, ' Apply ');
      const on = { x: button.x + 1, y: button.y };
      send(screen, MOVE, 'M', on);
      await settle(screen);
      expect(background(screen, on)).toBe(DEFAULT_BACKGROUND);
      send(screen, PRESS, 'M', on);
      await settle(screen);
      expect(background(screen, on)).toBe(DEFAULT_BACKGROUND);
      send(screen, PRESS, 'm', on);
      await settle(screen);
      expect(row.acted).toEqual(['Apply']);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('shows nothing and takes no press on a disabled button, and leaves other buttons to the host', async () => {
    const row = new ButtonRow(['Apply']);
    const screen = await showOnDomHost(row, { width: 80 });
    const osc22 = enableOsc22CursorCapture(screen.vt);
    try {
      await knowBackground(screen);
      row.buttons.get('Apply')!.disabled = true;
      const button = find(screen, ' Apply ');
      const on = { x: button.x + 1, y: button.y };
      send(screen, MOVE, 'M', on);
      await settle(screen);
      expect(osc22().at(-1)).toBe('not-allowed');
      expect(background(screen, on)).toBe(DEFAULT_BACKGROUND);
      send(screen, PRESS, 'M', on);
      send(screen, PRESS, 'm', on);
      await settle(screen);
      expect(row.acted).toEqual([]);
      row.buttons.get('Apply')!.disabled = false;
      await settle(screen);
      expect(osc22().at(-1)).toBe('pointer');
      expect(background(screen, on)).not.toBe(DEFAULT_BACKGROUND);
      const event = { x: 0, y: 0, screenX: on.x, screenY: on.y, width: 1, height: 1, shift: false, alt: false, ctrl: false };
      expect(row.handleMouse({ ...event, type: 'press', button: 'right' })).toBeUndefined();
      expect(row.handleMouse({ ...event, type: 'press', button: 'middle' })).toBeUndefined();
    } finally {
      screen.state.ui.stop();
    }
  });
});
