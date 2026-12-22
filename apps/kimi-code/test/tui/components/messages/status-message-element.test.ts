import { afterEach, describe, expect, it, vi } from 'vitest';
import chalk from 'chalk';

import { NoticeMessageComponent, StatusMessageComponent } from '#/tui/components/messages/status-message';

import { copyRows } from '../../../helpers/element-parity';
import { expectMessagesDrawnAsLines, findOnScreen, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const LONG =
  'Connected to the staging server and loaded 14 tools, so prompts can use them from the next turn on without a restart.';

afterEach(() => {
  copies.length = 0;
});

describe('status and notice elements', () => {
  it('look like their rendered lines', async () => {
    await expectMessagesDrawnAsLines(
      () => [
        new StatusMessageComponent('Model switched.'),
        new StatusMessageComponent(LONG, 'success'),
        new StatusMessageComponent('Failed:\r\n\tfirst reason\n\n  second reason 中文 👨‍👩‍👧‍👦\n', 'error'),
        new StatusMessageComponent(`Use ${chalk.bold.red('/dance off')} to stop,\nor ${chalk.underline('wait\na bit')}.`),
        new StatusMessageComponent(''),
        new NoticeMessageComponent('Session moved', undefined),
        new NoticeMessageComponent('Session moved', ''),
        new NoticeMessageComponent(LONG, `${LONG}\n\nsecond paragraph`),
        new NoticeMessageComponent('Rejected — "first line\nsecond line"', 'detail'),
      ],
      {
        'after an update': (messages) => {
          const [first] = messages;
          if (first instanceof StatusMessageComponent) first.updateContent(`${LONG}\nupdated`);
        },
      },
    );
  });

  it('copy as text without the indentation, and join wrapped rows again', async () => {
    const status = new StatusMessageComponent(`${LONG}\nSecond line.`);
    const notice = new NoticeMessageComponent('Session moved', 'to /srv/repo\nand back');
    await withMessages([status, notice], async (screen) => {
      expect(await copyRows(screen, copies, 'Connected', 'and back')).toBe(
        `${LONG}\nSecond line.\n\nSession moved\nto /srv/repo\nand back`,
      );
      expect(await findOnScreen(screen, 'without a restart')).toBe('1/1');
    });
  });
});
