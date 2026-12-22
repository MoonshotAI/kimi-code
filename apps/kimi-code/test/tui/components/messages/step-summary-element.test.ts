import { afterEach, describe, expect, it, vi } from 'vitest';

import { StatusMessageComponent } from '#/tui/components/messages/status-message';
import { StepSummaryComponent } from '#/tui/components/messages/step-summary';

import { copyRows } from '../../../helpers/element-parity';
import { expectMessagesDrawnAsLines, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

function summary(thinking: number, tool: number, message?: number): StepSummaryComponent {
  const component = new StepSummaryComponent();
  component.addCounts(thinking, tool, message);
  return component;
}

afterEach(() => {
  copies.length = 0;
});

describe('step summary element', () => {
  it('looks like its rendered line', async () => {
    await expectMessagesDrawnAsLines(
      () => [summary(0, 0), summary(12, 0), summary(3, 40, 2), summary(123_456_789, 123_456_789, 123_456_789)],
      {
        'after more steps': (messages) => {
          for (const message of messages) message.addCounts(1, 2, 3);
        },
      },
    );
  });

  it('is left out of a copy, like every collapsed row', async () => {
    const messages = [new StatusMessageComponent('before'), summary(3, 4), new StatusMessageComponent('after')];
    await withMessages(messages, async (screen) => {
      expect(await copyRows(screen, copies, 'before', 'after')).toBe('before\nafter');
    });
  });
});
