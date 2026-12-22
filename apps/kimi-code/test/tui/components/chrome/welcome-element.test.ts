import { afterEach, describe, expect, it, vi } from 'vitest';

import { WelcomeComponent } from '#/tui/components/chrome/welcome';
import { setRainbowDance, type RainbowDanceController } from '#/tui/easter-eggs/dance';
import type { AppState } from '#/tui/types';

import { copyRows, parityAppState, settle } from '../../../helpers/element-parity';
import { expectMessagesDrawnAsLines, findOnScreen, withMessages } from '../../../helpers/message-parity';

const copies = vi.hoisted(() => [] as string[]);

vi.mock('#/utils/clipboard/clipboard-text', async (importOriginal) => ({
  ...(await importOriginal<typeof import('#/utils/clipboard/clipboard-text')>()),
  copyTextToClipboard: async (text: string) => {
    copies.push(text);
    return 'native' as const;
  },
}));

function dance(phase: number): RainbowDanceController {
  return { colored: true, phase, start: vi.fn(), stop: vi.fn(), dispose: vi.fn() };
}

afterEach(() => {
  setRainbowDance(undefined);
  copies.length = 0;
});

describe('welcome box element', () => {
  it('looks like its rendered lines while the session state changes', async () => {
    const states: AppState[] = [];
    const welcome = (state: Partial<AppState>): WelcomeComponent => {
      const shown = { ...parityAppState(), ...state };
      states.push(shown);
      return new WelcomeComponent(shown);
    };
    const change = (patch: Partial<AppState>) => () => {
      for (const state of states) Object.assign(state, patch);
    };
    await expectMessagesDrawnAsLines(
      () => [
        welcome({}),
        welcome({ model: '' }),
        welcome({
          workDir: `/srv/${'deeply-nested-directory/'.repeat(6)}`,
          mcpServersSummary: '3 connected, 1 failed: a-server-with-a-long-name',
        }),
      ],
      {
        'after sign-in': change({ model: 'kimi-k2', mcpServersSummary: '2 connected' }),
        'in another session': change({ sessionId: 'sess-2', workDir: '/tmp/项目' }),
        'while dancing': () => {
          setRainbowDance(dance(1));
        },
        'on the next dance step': () => {
          setRainbowDance(dance(2));
        },
        'after the dance': () => {
          setRainbowDance(undefined);
        },
      },
    );
  }, 30_000);

  it('shows a changed session state on the next frame', async () => {
    const state = parityAppState();
    await withMessages([new WelcomeComponent(state)], async (screen) => {
      state.mcpServersSummary = '2 connected';
      screen.state.ui.requestRender();
      await settle(screen);
      expect(screen.vt.getViewport().join('\n')).toContain('MCP:       2 connected');
    });
  });

  it('copies without the border and the logo', async () => {
    await withMessages([new WelcomeComponent(parityAppState())], async (screen) => {
      expect(await copyRows(screen, copies, 'Welcome to Kimi Code!', 'Version:')).toBe(
        [
          'Welcome to Kimi Code!',
          'Send /help for help information.',
          '',
          'Directory: /tmp/kimi-test',
          'Session:   sess-1',
          'Model:     test-model',
          'Version:   0.0.0-test',
        ].join('\n'),
      );
      expect(await findOnScreen(screen, 'sess-1')).toBe('1/1');
    });
  });
});
