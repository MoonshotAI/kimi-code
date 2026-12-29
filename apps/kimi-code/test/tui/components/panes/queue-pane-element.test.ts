import { TuiDomScreen, type Component } from '@moonshot-ai/pi-tui';
import { DOM_ELEMENT, renderElementToAnsiLines, type DomComponent } from '@moonshot-ai/pi-tui/dom';
import { VirtualTerminal } from '@moonshot-ai/pi-tui/testing';
import chalk from 'chalk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DockPart } from '#/tui/components/chrome/dock-section';
import { QueuePaneComponent, type QueuePaneOptions } from '#/tui/components/panes/queue-pane';
import { DOCK_QUEUE_ROWS } from '#/tui/constant/rendering';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { documentTheme } from '#/tui/theme/dom-color';
import type { TUIState } from '#/tui/tui-state';

import {
  copyRows,
  expectSameBothWays,
  pointer,
  settle,
  showOnDomHost,
  type Shown,
  type Step,
} from '../../../helpers/element-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

class LegacyQueuePane extends QueuePaneComponent {
  protected override partElement(_part: DockPart): undefined {
    return undefined;
  }
}

function asShown(component: Component): Shown {
  return Object.assign(component, { focused: false });
}

function mountQueue(pane: QueuePaneComponent): (state: TUIState) => void {
  return (state) => {
    pane.setLayout({ maxBodyRows: DOCK_QUEUE_ROWS });
    state.queuePane = pane;
    state.queueContainer.clear();
    state.queueContainer.addChild(pane);
    state.ui.setFocus(state.editor);
  };
}

function sampleOptions(overrides: Partial<QueuePaneOptions> = {}): QueuePaneOptions {
  return {
    isCompacting: false,
    isStreaming: true,
    canSteerImmediately: true,
    scheduledCompaction: { promptId: 'p_compact', instruction: 'keep decisions' },
    availableModels: {
      'model-b': {
        provider: 'custom',
        model: 'upstream-b',
        displayName: 'Model B',
        maxContextSize: 100,
      },
    },
    messages: [
      { text: 'first prompt\nsecond line' },
      { text: 'ls -la src', mode: 'bash' },
      {
        text: '/model model-b',
        mode: 'model-switch',
        alias: 'model-b',
        thinking: 'high',
        persist: 'session',
        queuedAfterCompactionSerial: 0,
      },
    ],
    ...overrides,
  };
}

let chalkLevel = chalk.level;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  chalkLevel = chalk.level;
  chalk.level = 3;
});

afterEach(() => {
  copies.length = 0;
  vi.useRealTimers();
  chalk.level = chalkLevel;
  currentTheme.setPalette(darkColors);
});

describe('QueuePaneComponent DOM element', () => {
  it('renders 0 rows with no residual top border when empty in inline and docked modes', () => {
    const vt = new VirtualTerminal(80, 12);
    const screen = new TuiDomScreen(vt);
    screen.document.theme = documentTheme(currentTheme.palette);

    const inline = new QueuePaneComponent();
    const docked = new QueuePaneComponent({ maxBodyRows: DOCK_QUEUE_ROWS });
    const inlineEl = (inline as unknown as DomComponent)[DOM_ELEMENT]();
    const dockedEl = (docked as unknown as DomComponent)[DOM_ELEMENT]();
    screen.document.root.append(inlineEl, dockedEl);

    expect(renderElementToAnsiLines(inlineEl, 80)).toEqual([]);
    expect(renderElementToAnsiLines(dockedEl, 80)).toEqual([]);

    docked.setOptions(sampleOptions());
    expect(renderElementToAnsiLines(dockedEl, 80).length).toBeGreaterThan(0);

    docked.setOptions({
      messages: [],
      isCompacting: false,
      isStreaming: false,
      canSteerImmediately: false,
    });
    expect(renderElementToAnsiLines(dockedEl, 80)).toEqual([]);
  });

  it('matches legacy QueuePane cell-for-cell across states, widths, and theme switches', async () => {
    const update =
      (options: QueuePaneOptions): Step =>
      (screen) => {
        screen.state.queuePane.setOptions(options);
        screen.state.ui.requestRender();
      };

    for (const width of [120, 80]) {
      let domPane: QueuePaneComponent | undefined;
      await expectSameBothWays(
        (_record, linesOnly) => {
          const pane = linesOnly ? new LegacyQueuePane() : new QueuePaneComponent();
          if (!linesOnly) domPane = pane;
          pane.setOptions(sampleOptions());
          return asShown(pane);
        },
        [
          () => {
            expect(domPane !== undefined && DOM_ELEMENT in domPane).toBe(true);
            expect((domPane as unknown as DomComponent)[DOM_ELEMENT]().isConnected).toBe(true);
          },
          update({
            messages: [],
            scheduledCompaction: { promptId: 'p_compact' },
            isCompacting: false,
            isStreaming: true,
            canSteerImmediately: false,
          }),
          update({
            messages: [
              { text: 'one' },
              { text: 'two' },
              { text: 'three' },
              { text: 'four' },
            ],
            isCompacting: false,
            isStreaming: true,
            canSteerImmediately: true,
          }),
          (screen) => {
            currentTheme.setPalette(lightColors);
            screen.state.ui.requestRender();
          },
          (screen) => {
            currentTheme.setPalette(darkColors);
            screen.state.ui.requestRender();
          },
          update({
            messages: [],
            isCompacting: false,
            isStreaming: false,
            canSteerImmediately: false,
          }),
        ],
        {
          width,
          height: 24,
          mount: (state, shown) => mountQueue(shown as unknown as QueuePaneComponent)(state),
        },
      );
    }
  });

  it('cuts the queued rows where the lines cut them and preserves ellipsis colors at narrow widths 56 and 36', async () => {
    const options: QueuePaneOptions = {
      isCompacting: false,
      isStreaming: true,
      canSteerImmediately: true,
      scheduledCompaction: { promptId: 'p_compact', instruction: 'preserve every important decision' },
      messages: [
        { text: 'a'.repeat(80) },
        { text: 'echo ' + 'b'.repeat(80), mode: 'bash' },
      ],
    };
    for (const width of [56, 36]) {
      const legacy = new LegacyQueuePane();
      const native = new QueuePaneComponent();
      legacy.setOptions(options);
      native.setOptions(options);
      const before = await showOnDomHost(asShown(legacy), {
        width,
        height: 20,
        mount: (state) => mountQueue(legacy)(state),
      });
      const after = await showOnDomHost(asShown(native), {
        width,
        height: 20,
        mount: (state) => mountQueue(native)(state),
      });
      try {
        await settle(before);
        await settle(after);
        const queued = (screen: typeof after): string[] => screen.vt.getViewport().filter((row) => /Scheduled|❯/.test(row));
        expect(queued(after), `width ${String(width)}`).toEqual(queued(before));
        const rows = after.vt.getViewport();
        for (const prefix of ['Scheduled /compact', '❯ aaa', '❯ $ echo']) {
          const y = rows.findIndex((row) => row.includes(prefix));
          expect(y).toBeGreaterThanOrEqual(0);
          const ellipsisX = rows[y]!.indexOf('…');
          expect(ellipsisX).toBeGreaterThan(0);
          expect(after.vt.getCell(ellipsisX, y).fg).toBe(after.vt.getCell(ellipsisX - 1, y).fg);
        }
      } finally {
        before.state.ui.stop();
        after.state.ui.stop();
      }
    }
  });

  it('copies queued messages without their pointers when a drag starts in them', async () => {
    const pane = new QueuePaneComponent();
    pane.setOptions(sampleOptions());
    const screen = await showOnDomHost(asShown(pane), { width: 100, height: 22, mount: mountQueue(pane) });
    try {
      await settle(screen);
      pointer(0, 'first prompt')(screen);
      pointer(32, '$ ls -la src', 'M', '$ ls -la src'.length)(screen);
      pointer(0, '$ ls -la src', 'm', '$ ls -la src'.length)(screen);
      await settle(screen);
      expect(copies).toEqual(['first prompt second line\n$ ls -la src']);
    } finally {
      screen.state.ui.stop();
    }
  });

  it('leaves queued messages out of a drag that starts in the transcript', async () => {
    const pane = new QueuePaneComponent();
    pane.setOptions(sampleOptions());
    const screen = await showOnDomHost(asShown(pane), {
      width: 100,
      height: 22,
      mount: (state) => mountQueue(pane)(state),
    });
    try {
      await settle(screen);
      const copied = await copyRows(screen, copies, 'transcript line 0', 'ctrl-s to steer');
      expect(copied).toContain('transcript line 0');
      expect(copied).not.toContain('Scheduled /compact');
      expect(copied).not.toContain('first prompt');
      expect(copied).not.toContain('ls -la src');
      expect(copied).not.toContain('ctrl-s to steer');
    } finally {
      screen.state.ui.stop();
    }
  });
});
