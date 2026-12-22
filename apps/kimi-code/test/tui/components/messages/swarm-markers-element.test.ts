import { afterEach, describe, expect, it, vi } from 'vitest';

import { SwarmModeMarkerComponent } from '#/tui/components/messages/swarm-markers';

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

afterEach(() => {
  copies.length = 0;
});

describe('swarm mode marker elements', () => {
  it('look like their rendered lines', async () => {
    await expectMessagesDrawnAsLines(() => [
      new SwarmModeMarkerComponent('active'),
      new SwarmModeMarkerComponent('inactive'),
      new SwarmModeMarkerComponent('ended'),
    ]);
  });

  it('copy without the marker', async () => {
    const messages = [new SwarmModeMarkerComponent('active'), new SwarmModeMarkerComponent('ended')];
    await withMessages(messages, async (screen) => {
      expect(await copyRows(screen, copies, '● Swarm activated', 'Swarm ended')).toBe('Swarm activated\n\nSwarm ended');
    });
  });
});
