import { lstat, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createKimiHarness, loadRuntimeConfigSafe } from '@moonshot-ai/kimi-code-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SlashCommandHost } from '#/tui/commands';
import { currentTuiConfig } from '#/tui/commands/config';
import {
  DEFAULT_TUI_CONFIG,
  INVALID_TUI_CONFIG_MESSAGE,
  saveTuiConfig,
  type TuiMode,
} from '#/tui/config';
import {
  resolveWatchEnabled,
  TuiConfigWatchController,
} from '#/tui/controllers/tui-config-watch';

const tempDirs: string[] = [];

beforeEach(() => {
  vi.stubEnv('KIMI_CODE_WATCH', '');
  vi.stubEnv('KIMI_CODE_TUI_FULL_SCREEN', '');
  vi.stubEnv('TERM', 'xterm-256color');
  vi.stubEnv('TERMUX_VERSION', '');
  vi.stubEnv('TMUX', '');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('resolveWatchEnabled', () => {
  it('defaults to enabled and honors [watch] enabled', () => {
    expect(resolveWatchEnabled(undefined, '')).toBe(true);
    expect(resolveWatchEnabled({}, '')).toBe(true);
    expect(resolveWatchEnabled({ watch: {} }, '')).toBe(true);
    expect(resolveWatchEnabled({ watch: { enabled: true } }, '')).toBe(true);
    expect(resolveWatchEnabled({ watch: { enabled: false } }, '')).toBe(false);
  });

  it('lets KIMI_CODE_WATCH override config.toml', () => {
    expect(resolveWatchEnabled({ watch: { enabled: true } }, '0')).toBe(false);
    expect(resolveWatchEnabled({ watch: { enabled: true } }, 'false')).toBe(false);
    expect(resolveWatchEnabled({ watch: { enabled: false } }, '1')).toBe(true);
    expect(resolveWatchEnabled({ watch: { enabled: false } }, 'on')).toBe(true);
    expect(resolveWatchEnabled({ watch: { enabled: false } }, 'bogus')).toBe(false);
  });

  it('resolves [watch] enabled from the real SDK TOML schema with env override intact', async () => {
    const dir = await makeTempDir('kimi-tui-watch-schema-');
    const configPath = join(dir, 'config.toml');
    await writeFile(configPath, '[watch]\nenabled = false\n', 'utf-8');

    const { config, fileWarnings } = loadRuntimeConfigSafe(configPath, {});
    expect(fileWarnings).toEqual([]);
    expect(config.watch).toEqual({ enabled: false });
    expect(resolveWatchEnabled(config, '')).toBe(false);
    expect(resolveWatchEnabled(config, '1')).toBe(true);
    expect(resolveWatchEnabled(config, 'true')).toBe(true);
    expect(resolveWatchEnabled(config, '0')).toBe(false);

    await writeFile(configPath, '[watch]\nenabled = true\n', 'utf-8');
    const enabledConfig = loadRuntimeConfigSafe(configPath, {}).config;
    expect(resolveWatchEnabled(enabledConfig, '')).toBe(true);
    expect(resolveWatchEnabled(enabledConfig, 'false')).toBe(false);
  });
});

describe('TuiConfigWatchController', () => {
  it('applies external tui.toml edits automatically, including atomic replacement', async () => {
    const filePath = await setupConfigDir('theme = "dark"\n');
    const host = makeHost();
    const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
    try {
      await controller.sync();
      await writeFile(filePath, 'theme = "light"\nwheel_scroll_lines = 4\n', 'utf-8');

      await vi.waitFor(() => {
        expect(host.state.appState.theme).toBe('light');
        expect(host.state.appState.wheelScrollLines).toBe(4);
      });
      expect(host.showStatus).toHaveBeenCalledWith('Applied tui.toml changes.', 'success');

      await writeFile(`${filePath}.tmp`, 'theme = "dark"\nwheel_scroll_lines = 2\n', 'utf-8');
      await rename(`${filePath}.tmp`, filePath);

      await vi.waitFor(() => {
        expect(host.state.appState.theme).toBe('dark');
        expect(host.state.appState.wheelScrollLines).toBe(2);
      });
    } finally {
      controller.dispose();
    }
  });

  it('keeps the current config on invalid TOML and recovers on the next valid save', async () => {
    const filePath = await setupConfigDir('theme = "light"\n');
    const host = makeHost({ theme: 'light' });
    const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
    try {
      await controller.sync();
      await writeFile(filePath, 'theme = [broken\n', 'utf-8');

      await vi.waitFor(() => {
        expect(host.showStatus).toHaveBeenCalledWith(
          `${INVALID_TUI_CONFIG_MESSAGE} Keeping the current TUI config.`,
          'warning',
        );
      });
      expect(host.state.appState.theme).toBe('light');
      expect(host.applyTheme).not.toHaveBeenCalled();

      await writeFile(filePath, 'theme = "dark"\n', 'utf-8');
      await vi.waitFor(() => {
        expect(host.state.appState.theme).toBe('dark');
      });
    } finally {
      controller.dispose();
    }
  });

  it('skips equivalent saves and in-app writebacks without duplicate apply or toast', async () => {
    const filePath = await setupConfigDir('theme = "light"\n');
    const host = makeHost({ theme: 'light' });
    const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
    try {
      await controller.sync();
      await saveTuiConfig({ ...currentTuiConfig(host), theme: 'light' }, filePath);
      host.setAppState({ theme: 'light' });

      await writeFile(filePath, 'theme = "light"\nwheel_scroll_lines = 3\n', 'utf-8');
      await vi.waitFor(() => {
        expect(host.state.appState.wheelScrollLines).toBe(3);
      });

      expect(host.applyTheme).toHaveBeenCalledTimes(1);
      expect(host.showStatus).toHaveBeenCalledTimes(1);
      expect(host.showStatus).toHaveBeenCalledWith('Applied tui.toml changes.', 'success');
    } finally {
      controller.dispose();
    }
  });

  it('does not hot-reload when [watch] is disabled or KIMI_CODE_WATCH=false, and resumes when re-enabled', async () => {
    const filePath = await setupConfigDir('theme = "dark"\n');
    const host = makeHost({ watchEnabled: false });
    const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
    try {
      await controller.sync();
      await writeFile(filePath, 'theme = "light"\n', 'utf-8');

      host.harness.getConfig.mockResolvedValue({ watch: { enabled: true } });
      vi.stubEnv('KIMI_CODE_WATCH', '0');
      await controller.sync();
      await writeFile(filePath, 'theme = "dark"\nwheel_scroll_lines = 5\n', 'utf-8');

      vi.stubEnv('KIMI_CODE_WATCH', '');
      await controller.sync();
      await writeFile(filePath, 'theme = "light"\nwheel_scroll_lines = 2\n', 'utf-8');

      await vi.waitFor(() => {
        expect(host.state.appState.theme).toBe('light');
        expect(host.state.appState.wheelScrollLines).toBe(2);
      });
      expect(host.applyTheme).toHaveBeenCalledTimes(1);
    } finally {
      controller.dispose();
    }
  });

  it('stops applying pending edits after dispose', async () => {
    const filePath = await setupConfigDir('theme = "dark"\n');
    const host = makeHost();
    const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
    await controller.sync();
    controller.dispose();
    await writeFile(filePath, 'theme = "light"\n', 'utf-8');
    await controller.sync();

    expect(host.applyTheme).not.toHaveBeenCalled();
    expect(host.showStatus).not.toHaveBeenCalled();
  });

  it('honors [watch] from real harness getConfig for enable, disable, and KIMI_CODE_WATCH override', async () => {
    const homeDir = await makeTempDir('kimi-tui-watch-home-');
    const configPath = join(homeDir, 'config.toml');
    await writeFile(configPath, '[watch]\nenabled = false\n', 'utf-8');
    const harness = createKimiHarness({
      homeDir,
      identity: { productName: 'kimi-code-cli', version: '0.0.0-test', platform: 'kimi_code_cli' },
    });
    try {
      const base = makeHost({ theme: 'dark' });
      const host = { ...base, harness } as unknown as SlashCommandHost;
      expect((await harness.getConfig()).watch).toEqual({ enabled: false });

      const filePath = await setupConfigDir('theme = "dark"\n');
      const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
      try {
        await controller.sync();
        await writeFile(filePath, 'theme = "light"\nwheel_scroll_lines = 5\n', 'utf-8');

        await writeFile(configPath, '[watch]\nenabled = true\n', 'utf-8');
        await harness.getConfig({ reload: true });
        await controller.sync();
        await writeFile(filePath, 'theme = "light"\nwheel_scroll_lines = 2\n', 'utf-8');

        await vi.waitFor(
          () => {
            expect(base.state.appState.theme).toBe('light');
            expect(base.state.appState.wheelScrollLines).toBe(2);
          },
          { timeout: 10_000 },
        );
        expect(base.applyTheme).toHaveBeenCalledTimes(1);

        vi.stubEnv('KIMI_CODE_WATCH', '0');
        await controller.sync();
        await writeFile(filePath, 'theme = "dark"\nwheel_scroll_lines = 9\n', 'utf-8');

        vi.stubEnv('KIMI_CODE_WATCH', '');
        await controller.sync();
        await writeFile(filePath, 'theme = "dark"\nwheel_scroll_lines = 3\n', 'utf-8');

        await vi.waitFor(() => expect(base.state.appState.wheelScrollLines).toBe(3), {
          timeout: 10_000,
        });
        expect(base.applyTheme).toHaveBeenCalledTimes(2);
      } finally {
        controller.dispose();
      }
    } finally {
      await harness.close();
    }
  });

  it('hot-reloads in-place edits to a symlinked tui.toml target outside its directory', async () => {
    const { filePath, targetPath, externalDir } = await setupSymlinkConfig('theme = "dark"\n');
    const host = makeHost({ theme: 'dark' });
    const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
    try {
      await controller.sync();
      await writeFile(join(externalDir, 'unrelated.toml'), 'theme = "light"\n', 'utf-8');
      await writeFile(targetPath, 'theme = "light"\nwheel_scroll_lines = 4\n', 'utf-8');

      await vi.waitFor(
        () => {
          expect(host.state.appState.theme).toBe('light');
          expect(host.state.appState.wheelScrollLines).toBe(4);
        },
        { timeout: 10_000 },
      );
      expect(host.applyTheme).toHaveBeenCalledTimes(1);
      expect(host.showStatus).toHaveBeenCalledWith('Applied tui.toml changes.', 'success');
      expect((await lstat(filePath)).isSymbolicLink()).toBe(true);
    } finally {
      controller.dispose();
    }
  });

  it('hot-reloads atomic replacements of a symlinked tui.toml target', async () => {
    const { filePath, targetPath } = await setupSymlinkConfig('theme = "dark"\n');
    const host = makeHost({ theme: 'dark' });
    const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
    try {
      await controller.sync();
      await writeFile(`${targetPath}.tmp`, 'theme = "light"\nwheel_scroll_lines = 3\n', 'utf-8');
      await rename(`${targetPath}.tmp`, targetPath);

      await vi.waitFor(
        () => {
          expect(host.state.appState.theme).toBe('light');
          expect(host.state.appState.wheelScrollLines).toBe(3);
        },
        { timeout: 10_000 },
      );

      await writeFile(`${targetPath}.tmp`, 'theme = "dark"\nwheel_scroll_lines = 6\n', 'utf-8');
      await rename(`${targetPath}.tmp`, targetPath);

      await vi.waitFor(
        () => {
          expect(host.state.appState.theme).toBe('dark');
          expect(host.state.appState.wheelScrollLines).toBe(6);
        },
        { timeout: 10_000 },
      );
      expect(host.applyTheme).toHaveBeenCalledTimes(2);
      expect((await lstat(filePath)).isSymbolicLink()).toBe(true);
    } finally {
      controller.dispose();
    }
  });

  it('moves target watching to the new file when a tui.toml symlink is retargeted', async () => {
    const { localDir, externalDir, filePath } = await setupSymlinkConfig(
      'theme = "dark"\nwheel_scroll_lines = 1\n',
    );
    const targetA = join(externalDir, 'shared-theme.toml');
    const targetB = join(externalDir, 'retargeted-theme.toml');
    await writeFile(targetB, 'theme = "light"\nwheel_scroll_lines = 2\n', 'utf-8');
    const host = makeHost({ theme: 'dark' });
    const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
    try {
      await controller.sync();
      const nextLink = join(localDir, 'tui.next.toml');
      await symlink(targetB, nextLink);
      await rename(nextLink, filePath);

      await vi.waitFor(
        () => {
          expect(host.state.appState.theme).toBe('light');
          expect(host.state.appState.wheelScrollLines).toBe(2);
        },
        { timeout: 10_000 },
      );

      host.applyTheme.mockClear();
      host.showStatus.mockClear();
      await writeFile(targetA, 'theme = "dark"\nwheel_scroll_lines = 99\n', 'utf-8');
      await writeFile(targetB, 'theme = "dark"\nwheel_scroll_lines = 4\n', 'utf-8');

      await vi.waitFor(
        () => {
          expect(host.state.appState.theme).toBe('dark');
          expect(host.state.appState.wheelScrollLines).toBe(4);
        },
        { timeout: 10_000 },
      );
      expect(host.applyTheme).toHaveBeenCalledTimes(1);
      expect(host.showStatus).toHaveBeenCalledTimes(1);
    } finally {
      controller.dispose();
    }
  });

  it('creates and closes the symlink target watcher across [watch] toggles via sync', async () => {
    const { filePath, targetPath } = await setupSymlinkConfig('theme = "dark"\n');
    const host = makeHost({ watchEnabled: false });
    const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
    try {
      await controller.sync();
      await writeFile(targetPath, 'theme = "light"\nwheel_scroll_lines = 7\n', 'utf-8');

      host.harness.getConfig.mockResolvedValue({ watch: { enabled: true } });
      await controller.sync();
      await writeFile(`${targetPath}.tmp`, 'theme = "light"\nwheel_scroll_lines = 2\n', 'utf-8');
      await rename(`${targetPath}.tmp`, targetPath);
      await vi.waitFor(() => expect(host.state.appState.wheelScrollLines).toBe(2), { timeout: 10_000 });

      await writeFile(`${targetPath}.tmp`, 'theme = "light"\nwheel_scroll_lines = 4\n', 'utf-8');
      await rename(`${targetPath}.tmp`, targetPath);
      await vi.waitFor(() => expect(host.state.appState.wheelScrollLines).toBe(4), { timeout: 10_000 });
      expect(host.applyTheme).toHaveBeenCalledTimes(2);

      host.harness.getConfig.mockResolvedValue({ watch: { enabled: false } });
      await controller.sync();
      await writeFile(`${targetPath}.tmp`, 'theme = "dark"\nwheel_scroll_lines = 8\n', 'utf-8');
      await rename(`${targetPath}.tmp`, targetPath);

      host.harness.getConfig.mockResolvedValue({ watch: { enabled: true } });
      await controller.sync();
      await writeFile(`${targetPath}.tmp`, 'theme = "dark"\nwheel_scroll_lines = 5\n', 'utf-8');
      await rename(`${targetPath}.tmp`, targetPath);
      await vi.waitFor(
        () => {
          expect(host.state.appState.theme).toBe('dark');
          expect(host.state.appState.wheelScrollLines).toBe(5);
        },
        { timeout: 10_000 },
      );

      await writeFile(`${targetPath}.tmp`, 'theme = "dark"\nwheel_scroll_lines = 6\n', 'utf-8');
      await rename(`${targetPath}.tmp`, targetPath);
      await vi.waitFor(() => expect(host.state.appState.wheelScrollLines).toBe(6), { timeout: 10_000 });
      expect(host.applyTheme).toHaveBeenCalledTimes(4);
    } finally {
      controller.dispose();
    }
  });

  it('stops all target and original callbacks after dispose for a symlinked tui.toml', async () => {
    const { filePath, targetPath } = await setupSymlinkConfig('theme = "dark"\n');
    const host = makeHost({ theme: 'dark' });
    const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
    await controller.sync();
    await writeFile(targetPath, 'theme = "light"\n', 'utf-8');
    await vi.waitFor(() => expect(host.state.appState.theme).toBe('light'), { timeout: 10_000 });

    controller.dispose();
    host.applyTheme.mockClear();
    host.showStatus.mockClear();
    host.harness.getConfig.mockClear();

    await writeFile(targetPath, 'theme = "dark"\nwheel_scroll_lines = 9\n', 'utf-8');
    await controller.sync();

    expect(host.applyTheme).not.toHaveBeenCalled();
    expect(host.showStatus).not.toHaveBeenCalled();
    expect(host.harness.getConfig).not.toHaveBeenCalled();
  });

  it('keeps original-path watching working when tui.toml starts as a broken symlink', async () => {
    const root = await makeTempDir('kimi-tui-watch-broken-');
    const localDir = join(root, 'local');
    const externalDir = join(root, 'external');
    await mkdir(localDir, { recursive: true });
    await mkdir(externalDir, { recursive: true });
    const missingTarget = join(externalDir, 'missing-target.toml');
    const filePath = join(localDir, 'tui.toml');
    await symlink(missingTarget, filePath);

    const host = makeHost({ theme: 'dark' });
    const controller = new TuiConfigWatchController({ host, filePath, debounceMs: 10 });
    try {
      await controller.sync();
      const replacement = join(localDir, 'tui.replacement.toml');
      await writeFile(replacement, 'theme = "light"\nwheel_scroll_lines = 4\n', 'utf-8');
      await rename(replacement, filePath);

      await vi.waitFor(
        () => {
          expect(host.state.appState.theme).toBe('light');
          expect(host.state.appState.wheelScrollLines).toBe(4);
        },
        { timeout: 10_000 },
      );
      expect((await lstat(filePath)).isSymbolicLink()).toBe(false);
    } finally {
      controller.dispose();
    }
  });
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function setupSymlinkConfig(initial: string): Promise<{
  readonly localDir: string;
  readonly externalDir: string;
  readonly filePath: string;
  readonly targetPath: string;
}> {
  const root = await makeTempDir('kimi-tui-watch-symlink-');
  const localDir = join(root, 'local');
  const externalDir = join(root, 'external');
  await mkdir(localDir, { recursive: true });
  await mkdir(externalDir, { recursive: true });
  const targetPath = join(externalDir, 'shared-theme.toml');
  await writeFile(targetPath, initial, 'utf-8');
  const filePath = join(localDir, 'tui.toml');
  await symlink(targetPath, filePath);
  return { localDir, externalDir, filePath, targetPath };
}

async function setupConfigDir(initial: string): Promise<string> {
  const dir = join(tmpdir(), `kimi-tui-watch-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  tempDirs.push(dir);
  await mkdir(dir, { recursive: true });
  const filePath = join(dir, 'tui.toml');
  await writeFile(filePath, initial, 'utf-8');
  return filePath;
}

function makeHost({
  theme = 'dark',
  watchEnabled = true,
}: {
  readonly theme?: string;
  readonly watchEnabled?: boolean;
} = {}) {
  const defaults = structuredClone(DEFAULT_TUI_CONFIG);
  const state = {
    appState: {
      ...defaults,
      theme,
      tuiMode: undefined as TuiMode | undefined,
      wheelScrollLines: undefined,
      followUpBehavior: undefined,
    },
    transcriptContainer: { setPresentationOptions: vi.fn() },
    editor: { setDisablePasteBurst: vi.fn() },
    ui: { mode: 'regular' as TuiMode },
  };
  return {
    state,
    harness: {
      getConfig: vi.fn(async () => ({ watch: { enabled: watchEnabled } })),
    },
    setAppState: vi.fn((patch: Record<string, unknown>) => {
      Object.assign(state.appState, patch);
    }),
    applyTheme: vi.fn((next: string) => {
      state.appState.theme = next;
    }),
    refreshTerminalThemeTracking: vi.fn(),
    switchTuiMode: vi.fn((mode: TuiMode) => ({ status: 'unchanged' as const, mode })),
    showStatus: vi.fn(),
    showNotice: vi.fn(),
  } as unknown as SlashCommandHost & {
    readonly harness: { readonly getConfig: ReturnType<typeof vi.fn> };
    readonly applyTheme: ReturnType<typeof vi.fn>;
    readonly showStatus: ReturnType<typeof vi.fn>;
  };
}
