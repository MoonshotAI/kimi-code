import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeviceCodeBoxComponent } from '#/tui/components/chrome/device-code-box';
import { openUrl } from '#/utils/open-url';
import { toTerminalHyperlink } from '#/utils/terminal-hyperlink';

import { click, copyRows, settle } from '../../../helpers/element-parity';
import { expectMessagesDrawnAsLines, findOnScreen, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

vi.mock('#/utils/open-url', () => ({ openUrl: vi.fn() }));

vi.mock('#/utils/terminal-hyperlink', async (importOriginal) => {
  const original = await importOriginal<typeof import('#/utils/terminal-hyperlink')>();
  return { ...original, toTerminalHyperlink: vi.fn(original.toTerminalHyperlink) };
});

const URL = 'https://auth.example.com/device?user_code=ABCD-EFGH';
const LONG_URL = `${URL}&redirect=${'long-value-'.repeat(10)}`;

afterEach(() => {
  copies.length = 0;
  vi.mocked(openUrl).mockClear();
  vi.mocked(toTerminalHyperlink).mockReset();
});

describe('device code box element', () => {
  it('looks like its rendered lines, apart from the link', async () => {
    vi.mocked(toTerminalHyperlink).mockImplementation((text) => text);
    await expectMessagesDrawnAsLines(() => [
      new DeviceCodeBoxComponent({ title: 'Sign in to Kimi', url: URL, code: 'ABCD-EFGH' }),
      new DeviceCodeBoxComponent({
        title: 'Sign in to a provider with a name that does not fit into a narrow terminal window at all',
        url: LONG_URL,
        code: 'ABCD-EFGH',
        hint: 'Press Esc to cancel. The code expires in fifteen minutes, 请尽快完成授权 before it does.',
      }),
    ]);
  });

  it('copies without the border', async () => {
    const box = new DeviceCodeBoxComponent({ title: 'Sign in to Kimi', url: URL, code: 'ABCD-EFGH' });
    await withMessages([box], async (screen) => {
      expect(await copyRows(screen, copies, 'Sign in', 'Verification code')).toBe(
        `Sign in to Kimi\n\nVisit the URL below in your browser to authorize:\n${URL}\n\nVerification code:  ABCD-EFGH`,
      );
      expect(await findOnScreen(screen, 'user_code')).toBe('1/1');
    });
  });

  it('still shows its text in a terminal too narrow for a box around it', async () => {
    const box = new DeviceCodeBoxComponent({ title: 'Sign in', url: URL, code: 'ABCD-EFGH' });
    await withMessages(
      [box],
      (screen) => {
        expect(screen.vt.getViewport().join('\n')).toContain('Sig…');
      },
      { width: 6 },
    );
  });

  it('opens the whole address with a click, also when the terminal is too narrow to show it', async () => {
    const box = new DeviceCodeBoxComponent({ title: 'Sign in', url: LONG_URL, code: 'ABCD-EFGH' });
    await withMessages(
      [box],
      async (screen) => {
        click('https://auth')(screen);
        await settle(screen);
        expect(openUrl).toHaveBeenCalledExactlyOnceWith(LONG_URL);
      },
      { width: 60 },
    );
  });
});
