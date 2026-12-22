import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CompactionComponent } from '#/tui/components/dialogs/compaction';

import { copyRows, settle } from '../../../helpers/element-parity';
import { expectMessagesDrawnAsLines, findOnScreen, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const BLINK_MS = 500;
const TIP = 'type a message while the agent works and press Ctrl+S to hand it over in the middle of the turn';
const SUMMARY =
  'The user wants the report generator moved to the new storage API without any change in the public output.\n\n  - core is done\n中文 line';

function setExpanded(expanded: boolean) {
  return (messages: readonly CompactionComponent[]) => {
    for (const message of messages) message.setExpanded(expanded);
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
  copies.length = 0;
});

describe('compaction element', () => {
  it('looks like its rendered lines from the start to the end', async () => {
    await expectMessagesDrawnAsLines(
      () => [
        new CompactionComponent(),
        new CompactionComponent(undefined, undefined, TIP),
        new CompactionComponent(undefined, 'keep the recent files only, and everything the user said about the storage API'),
        new CompactionComponent(undefined, 'keep the plan', TIP),
      ],
      {
        'one blink later': (messages) => {
          if (messages.length > 0) vi.advanceTimersByTime(BLINK_MS / 2);
        },
        'two blinks later': () => {
          vi.advanceTimersByTime(BLINK_MS / 2);
        },
        'done or canceled': (messages) => {
          messages[0]!.markDone();
          messages[1]!.markCanceled();
          messages[2]!.markDone(120_000, 8_000, SUMMARY);
          messages[3]!.markDone(120_000, 8_000, SUMMARY);
        },
        expanded: setExpanded(true),
        'collapsed again': setExpanded(false),
      },
    );
  });

  it('blinks in place, and copies without the bullet, the hint and the indentation', async () => {
    let render = (): void => {};
    const message = new CompactionComponent({ requestRender: () => { render(); } } as never, 'keep the plan');
    await withMessages([message], async (screen) => {
      render = () => {
        screen.state.ui.requestRender();
      };
      const shown = (): string => screen.vt.getViewport().join('\n');
      expect(shown()).toContain('● Compacting');
      vi.advanceTimersByTime(BLINK_MS);
      await settle(screen);
      expect(shown()).toContain('  Compacting');
      expect(shown()).not.toContain('● Compacting');
      message.markDone(120_000, 8_000, 'First line.\n\nSecond line.');
      message.setExpanded(true);
      await settle(screen);
      expect(shown()).toContain('(Ctrl-O to hide');
      expect(await copyRows(screen, copies, 'Compaction complete', 'Second line.')).toBe(
        'Compaction complete (120000 → 8000 tokens)\nkeep the plan\nFirst line.\n\nSecond line.',
      );
      expect(await findOnScreen(screen, 'Second line')).toBe('1/1');
    });
  });
});
