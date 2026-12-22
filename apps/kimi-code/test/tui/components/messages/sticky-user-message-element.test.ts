import { afterEach, describe, expect, it, vi } from 'vitest';

import { StatusMessageComponent } from '#/tui/components/messages/status-message';
import { StickyUserMessageComponent } from '#/tui/components/messages/sticky-user-message';
import { UserMessageComponent } from '#/tui/components/messages/user-message';
import { currentTheme, darkColors, lightColors } from '#/tui/theme';
import { markTranscriptComponent } from '#/tui/utils/transcript-component-metadata';

import { click, pointer, settle, wheel } from '../../../helpers/element-parity';
import {
  expectMessagesDrawnAsLines,
  inTrueColor,
  withMessages,
  type MessageScreen,
} from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

const TEXT = '/skill:review the parser changes in packages/core and list every caller that depends on the old order';

function pinned(message: UserMessageComponent | StatusMessageComponent, summary: string): StickyUserMessageComponent {
  const component = new StickyUserMessageComponent(() => {});
  component.setJudgment({ component: message, summary, targetY: 0 });
  return component;
}

async function shownRows(screen: MessageScreen): Promise<string[]> {
  screen.state.ui.requestRender();
  await settle(screen);
  return screen.vt.getViewport();
}

afterEach(() => {
  currentTheme.setPalette(darkColors);
  copies.length = 0;
});

describe('pinned user message element', () => {
  it('looks like its rendered line', async () => {
    const steer = new UserMessageComponent('and then?', undefined, undefined, undefined, true);
    await expectMessagesDrawnAsLines(
      () => {
        steer.setSteerPending(true);
        return [
          new StickyUserMessageComponent(() => {}),
          pinned(new UserMessageComponent('continue'), 'continue'),
          pinned(new UserMessageComponent(TEXT, undefined, undefined, ['review']), TEXT),
          pinned(new StatusMessageComponent('Activated skill'), TEXT),
          pinned(steer, 'and then?'),
        ];
      },
      {
        'after the agent read the message': () => {
          steer.setSteerPending(false);
        },
        'after another message was pinned': ([first, second]) => {
          const message = new UserMessageComponent('second question');
          first!.setJudgment({ component: message, summary: 'second question', targetY: 4 });
          second!.setJudgment(null);
        },
      },
    );
  });

  it('stays above the scrolled transcript, follows the theme, and jumps back on a click', async () => {
    const user = new UserMessageComponent('What changed?', undefined, undefined, undefined, true);
    markTranscriptComponent(user, {
      id: 'user-1',
      kind: 'user',
      content: 'What changed?',
      renderMode: 'plain',
    });
    const rows = Array.from({ length: 40 }, (_, row) => new StatusMessageComponent(`row ${String(row)}`));
    await inTrueColor(() =>
      withMessages(
        [user, ...rows],
        async (screen) => {
          wheel('row 30', false)(screen);
          expect((await shownRows(screen))[0]).toContain('❯ What changed?');
          expect(screen.vt.getCell(4, 0).dim).toBe(true);
          user.setSteerPending(false);
          await shownRows(screen);
          expect(screen.vt.getCell(4, 0).dim).toBe(false);
          const dark = screen.vt.getCell(4, 0).fg;
          currentTheme.setPalette(lightColors);
          await shownRows(screen);
          expect(screen.vt.getCell(4, 0).fg).not.toBe(dark);

          pointer(0, '❯ What changed?')(screen);
          pointer(32, 'What changed?', 'M', 13)(screen);
          pointer(0, 'What changed?', 'm', 13)(screen);
          await vi.waitFor(() => {
            expect(copies).toEqual(['What changed?']);
          });
          click('What changed?')(screen);
          const top = await shownRows(screen);
          expect(top.join('\n')).toContain('row 0');
        },
        { height: 20 },
      ),
    );
  });
});
