import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
});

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
