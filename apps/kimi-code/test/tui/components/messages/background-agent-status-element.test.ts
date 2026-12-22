import { afterEach, describe, expect, it, vi } from 'vitest';

import { BackgroundAgentStatusComponent } from '#/tui/components/messages/background-agent-status';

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

const DETAIL =
  'compared the two parsers, ran the whole suite twice and found one flaky case that fails only under load on slow machines';

afterEach(() => {
  copies.length = 0;
});

describe('background agent status elements', () => {
  it('look like their rendered lines', async () => {
    await expectMessagesDrawnAsLines(() => [
      new BackgroundAgentStatusComponent({ phase: 'started', headline: 'explore agent started in background' }),
      new BackgroundAgentStatusComponent({
        phase: 'completed',
        headline: 'explore agent completed in background',
        detail: DETAIL,
      }),
      new BackgroundAgentStatusComponent({ phase: 'failed', headline: 'coder agent failed', detail: 'line one\nline two' }),
      new BackgroundAgentStatusComponent({ phase: 'killed', headline: 'coder agent 已停止', detail: '' }),
    ]);
  });

  it('copy without the marker', async () => {
    const message = new BackgroundAgentStatusComponent({ phase: 'failed', headline: 'coder agent failed', detail: DETAIL });
    await withMessages([message], async (screen) => {
      expect(await copyRows(screen, copies, '✗ coder', 'slow machines')).toBe(`coder agent failed (${DETAIL})`);
      expect(await findOnScreen(screen, 'flaky case')).toBe('1/1');
    });
  });
});
