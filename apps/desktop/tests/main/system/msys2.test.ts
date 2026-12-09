import { describe, expect, it, vi } from 'vitest';
import {
  detectMsys2Bash,
  getMsys2Status,
  installMsys2,
  skipMsys2Prompt,
  type Msys2Deps,
} from '../../../src/main/system/msys2';

const BASH = 'C:\\msys64\\usr\\bin\\bash.exe';

function deps(overrides: Partial<Msys2Deps> = {}): Msys2Deps {
  return {
    platform: 'win32',
    env: {},
    markerPath: 'C:\\data\\msys2-prompted',
    isFile: () => Promise.resolve(false),
    writeMarker: () => Promise.resolve(),
    run: () => Promise.resolve(0),
    ...overrides,
  };
}

describe('getMsys2Status', () => {
  it('does not prompt outside Windows', async () => {
    await expect(getMsys2Status(deps({ platform: 'linux' }))).resolves.toEqual({
      shouldPrompt: false,
      installed: false,
    });
  });

  it('prompts on Windows when no shell, marker, or MSYS2 bash exists', async () => {
    await expect(getMsys2Status(deps())).resolves.toEqual({
      shouldPrompt: true,
      installed: false,
    });
  });

  it('skips the prompt when KIMI_SHELL_PATH is pinned', async () => {
    await expect(
      getMsys2Status(deps({ env: { KIMI_SHELL_PATH: 'C:\\tools\\bash.exe' } })),
    ).resolves.toEqual({ shouldPrompt: false, installed: false });
  });

  it('reports an installed MSYS2 bash without prompting', async () => {
    await expect(
      getMsys2Status(deps({ isFile: (path) => Promise.resolve(path === BASH) })),
    ).resolves.toEqual({ shouldPrompt: false, installed: true, bashPath: BASH });
  });

  it('does not prompt again after the marker was written', async () => {
    await expect(
      getMsys2Status(deps({ isFile: (path) => Promise.resolve(path.endsWith('msys2-prompted')) })),
    ).resolves.toEqual({ shouldPrompt: false, installed: false });
  });
});

describe('detectMsys2Bash', () => {
  it('accepts an existing KIMI_SHELL_PATH inside an msys64 tree', async () => {
    const override = 'D:\\msys64\\usr\\bin\\bash.exe';
    await expect(
      detectMsys2Bash(
        deps({
          env: { KIMI_SHELL_PATH: override },
          isFile: (path) => Promise.resolve(path === override),
        }),
      ),
    ).resolves.toBe(override);
  });

  it('ignores a stale KIMI_SHELL_PATH and falls back to the default install', async () => {
    await expect(
      detectMsys2Bash(
        deps({
          env: { KIMI_SHELL_PATH: 'D:\\msys64\\usr\\bin\\bash.exe' },
          isFile: (path) => Promise.resolve(path === BASH),
        }),
      ),
    ).resolves.toBe(BASH);
  });
});

describe('installMsys2', () => {
  it('installs through winget and returns the verified bash', async () => {
    const run = vi.fn<(command: string, args: readonly string[]) => Promise<number | null>>(
      () => Promise.resolve(0),
    );
    await expect(
      installMsys2(deps({ run, isFile: (path) => Promise.resolve(path === BASH) })),
    ).resolves.toEqual({ ok: true, bashPath: BASH });
    expect(run).toHaveBeenCalledWith(
      'winget',
      expect.arrayContaining(['install', 'MSYS2.MSYS2', '--disable-interactivity']),
    );
  });

  it('reports a missing winget', async () => {
    await expect(installMsys2(deps({ run: () => Promise.resolve(null) }))).resolves.toEqual({
      ok: false,
      error: 'winget-not-found',
    });
  });

  it('reports a failed winget exit', async () => {
    await expect(installMsys2(deps({ run: () => Promise.resolve(1) }))).resolves.toEqual({
      ok: false,
      error: 'winget-failed',
    });
  });

  it('reports a missing bash after a successful winget exit', async () => {
    await expect(installMsys2(deps())).resolves.toEqual({
      ok: false,
      error: 'bash-not-found',
    });
  });
});

describe('skipMsys2Prompt', () => {
  it('writes the one-time marker', async () => {
    const writeMarker = vi.fn<() => Promise<void>>(() => Promise.resolve());
    await skipMsys2Prompt(deps({ writeMarker }));
    expect(writeMarker).toHaveBeenCalledTimes(1);
  });
});
