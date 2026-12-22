import { afterEach, describe, expect, it, vi } from 'vitest';

import { CronMessageComponent } from '#/tui/components/messages/cron-message';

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

const PROMPT =
  'Check the nightly build, and when it failed, open the log of the first failing job and summarize the reason in one paragraph.';

afterEach(() => {
  copies.length = 0;
});

describe('scheduled reminder elements', () => {
  it('look like their rendered lines', async () => {
    await expectMessagesDrawnAsLines(() => [
      new CronMessageComponent(PROMPT, { jobId: 'a1b2', cron: '0 9 * * 1-5', recurring: true }),
      new CronMessageComponent('first line\n\n  second line 中文', {
        jobId: 'a1b2',
        cron: '30 7 22 12 *',
        recurring: false,
        coalescedCount: 3,
        stale: true,
      }),
      new CronMessageComponent(PROMPT, { missedCount: 4 }),
      new CronMessageComponent('ping', {}),
      new CronMessageComponent('', { cron: '* * * * *' }),
    ]);
  });

  it('copy as text and join wrapped rows again', async () => {
    const message = new CronMessageComponent(PROMPT, { jobId: 'a1b2', cron: '0 9 * * *' });
    await withMessages([message], async (screen) => {
      expect(await copyRows(screen, copies, 'Scheduled', 'paragraph.')).toBe(
        `Scheduled reminder fired\n0 9 * * * | job a1b2\n${PROMPT}`,
      );
      expect(await findOnScreen(screen, 'nightly build')).toBe('1/1');
    });
  });
});
