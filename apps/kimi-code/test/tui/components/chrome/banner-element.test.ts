import { afterEach, describe, expect, it, vi } from 'vitest';

import { BannerComponent } from '#/tui/components/chrome/banner';
import type { BannerState } from '#/tui/types';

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

const MAIN = 'A new model is available for every plan, and it answers long questions about large projects much faster.';
const SUB = 'Send /model to switch to it, or read https://example.com/models first to see what has changed.';

function banner(state: Pick<BannerState, 'tag' | 'mainText' | 'subText'>): BannerComponent {
  return new BannerComponent({ key: 'news', display: 'always', ...state });
}

afterEach(() => {
  copies.length = 0;
});

describe('banner element', () => {
  it('looks like its rendered lines', async () => {
    await expectMessagesDrawnAsLines(() => [
      banner({ tag: 'New', mainText: MAIN, subText: SUB }),
      banner({ tag: null, mainText: MAIN, subText: SUB }),
      banner({ tag: 'New', mainText: 'short', subText: null }),
      banner({ tag: 'New', mainText: 'one\n\n  two 中文', subText: 'three\n\nfour' }),
      banner({ tag: 'Limited time offer for you', mainText: MAIN, subText: SUB }),
      banner({ tag: 'A tag that needs more columns than the terminal has', mainText: MAIN, subText: SUB }),
      banner({ tag: 'New', mainText: null, subText: SUB }),
      banner({ tag: 'A tag that needs more columns than the terminal has', mainText: null, subText: null }),
      banner({ tag: null, mainText: '', subText: SUB }),
    ]);
  });

  it('copies without the star, and joins wrapped rows again', async () => {
    await withMessages([banner({ tag: 'New', mainText: MAIN, subText: SUB })], async (screen) => {
      expect(await copyRows(screen, copies, '✦ New', 'what has changed.')).toBe(`New ${MAIN}\n${SUB}`);
      expect(await findOnScreen(screen, 'large projects')).toBe('1/1');
    });
  });

  it.each([
    { tag: 'New', mainText: null, subText: 'details', width: 80, copied: 'New\ndetails' },
    {
      tag: 'Limited time offer',
      mainText: 'Main text',
      subText: 'details',
      width: 34,
      copied: 'Limited time offer\nMain text\ndetails',
    },
  ])('copies a tag on a row of its own without a space after it, $width columns', async ({ width, copied, ...state }) => {
    await withMessages(
      [banner(state)],
      async (screen) => {
        expect(await copyRows(screen, copies, state.tag, 'details')).toBe(copied);
      },
      { width },
    );
  });
});
