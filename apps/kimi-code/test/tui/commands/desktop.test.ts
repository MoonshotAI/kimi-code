import { describe, expect, it, mock, spyOn } from 'bun:test';

import type { KimiRegionProfile } from '@moonshot-ai/kimi-code-oauth';

import { handleDesktopCommand } from '#/tui/commands/desktop';
import type { SlashCommandHost } from '#/tui/commands/dispatch';
import * as openUrlModule from '#/utils/open-url';
import * as regionModule from '#/utils/region';

const mocks = {
  openUrl: spyOn(openUrlModule, 'openUrl').mockImplementation(() => {}),
  currentKimiProfile: spyOn(regionModule, 'currentKimiProfile').mockImplementation(
    () => ({ siteBase: 'https://example.com' }) as unknown as KimiRegionProfile,
  ),
};

describe('handleDesktopCommand', () => {
  it('shows the region-derived desktop app page URL and opens it in the browser', async () => {
    mocks.openUrl.mockClear();
    const host = { showStatus: mock() } as unknown as SlashCommandHost;

    await handleDesktopCommand(host);

    expect(host.showStatus).toHaveBeenCalledWith(
      expect.stringContaining('https://example.com/code'),
    );
    expect(mocks.openUrl).toHaveBeenCalledWith('https://example.com/code', undefined, undefined);
  });

  it('hands off an active session via kimi-code:// deep link after TUI stops', async () => {
    mocks.openUrl.mockClear();
    let foregroundTask: ((code: number) => Promise<void>) | undefined;
    let stopped = false;
    const host = {
      session: { id: 'sess_123' },
      showStatus: mock(),
      setExitOpenUrl: mock(),
      setExitForegroundTask: mock((task: (code: number) => Promise<void>) => {
        foregroundTask = task;
      }),
      stop: mock(() => {
        stopped = true;
        return Promise.resolve();
      }),
    } as unknown as SlashCommandHost;

    await handleDesktopCommand(host);

    expect(stopped).toBe(true);
    expect(host.setExitOpenUrl).toHaveBeenCalledWith('kimi-code://sessions/sess_123');
    expect(mocks.openUrl).not.toHaveBeenCalled();
    expect(foregroundTask).toBeDefined();

    await foregroundTask!(0);
    expect(mocks.openUrl).toHaveBeenCalledWith(
      'kimi-code://sessions/sess_123',
      expect.any(Function),
      undefined,
    );
  });

  it('opens the install page when called with install argument even if a session is active', async () => {
    mocks.openUrl.mockClear();
    const host = {
      session: { id: 'sess_123' },
      showStatus: mock(),
      stop: mock(),
    } as unknown as SlashCommandHost;

    await handleDesktopCommand(host, 'install');

    expect(host.showStatus).toHaveBeenCalledWith(
      expect.stringContaining('https://example.com/code'),
    );
    expect(mocks.openUrl).toHaveBeenCalledWith('https://example.com/code', undefined, undefined);
    expect(host.stop).not.toHaveBeenCalled();
  });
});
