import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { mp4Header, solidPng } from '@moonshot-ai/testkit/fixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readClipboardMedia } from '#/utils/clipboard/clipboard-image';
import type { ClipboardModule } from '#/utils/clipboard/clipboard-native';

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawnSync: vi.fn(),
}));

type Offers = Readonly<Record<string, Uint8Array | string>>;

const WAYLAND = { WAYLAND_DISPLAY: 'wayland-0' };
const WSL = { WSL_DISTRO_NAME: 'Ubuntu' };
const X11 = { DISPLAY: ':0' };
const PICTURE = solidPng(3, 2);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'clip-linux-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function envSeenByWindows(env: NodeJS.ProcessEnv | undefined, name: string): string | undefined {
  const shared = (env?.['WSLENV'] ?? '').split(':').some((entry) => entry.split('/')[0] === name);
  return shared ? env?.[name] : undefined;
}

function installTools(tools: {
  wlPaste?: Offers;
  xclip?: Offers;
  xclipListsTargets?: boolean;
  windows?: Uint8Array | 'empty';
}): { windowsFile: () => string | undefined } {
  let windowsFile: string | undefined;
  const run = (command: string, args: readonly string[], env: NodeJS.ProcessEnv | undefined): Uint8Array | string | undefined => {
    if (command === 'wl-paste' && tools.wlPaste !== undefined) {
      if (args[0] === '--list-types') return `${Object.keys(tools.wlPaste).join('\n')}\n`;
      return tools.wlPaste[String(args[args.indexOf('--type') + 1])];
    }
    if (command === 'xclip' && tools.xclip !== undefined) {
      const target = String(args[args.indexOf('-t') + 1]);
      if (target !== 'TARGETS') return tools.xclip[target];
      return tools.xclipListsTargets === false ? undefined : ['TARGETS', ...Object.keys(tools.xclip)].join('\n');
    }
    if (command === 'wslpath' && tools.windows !== undefined) {
      windowsFile = String(args[1]);
      return String.raw`\\wsl.localhost\Ubuntu\tmp\clip.png` + '\n';
    }
    if (command === 'powershell.exe' && windowsFile !== undefined && envSeenByWindows(env, 'KIMI_WSL_CLIPBOARD_IMAGE_PATH') === String.raw`\\wsl.localhost\Ubuntu\tmp\clip.png`) {
      if (tools.windows === undefined || tools.windows === 'empty') return 'empty\r\n';
      writeFileSync(windowsFile, tools.windows);
      return 'ok\r\n';
    }
    return undefined;
  };
  vi.mocked(spawnSync).mockImplementation(((command: string, args: readonly string[], options?: { env?: NodeJS.ProcessEnv }) => {
    const stdout = run(command, args, options?.env);
    return stdout === undefined ? { status: 1, stdout: Buffer.alloc(0) } : { status: 0, stdout: Buffer.from(stdout as string) };
  }) as unknown as typeof spawnSync);
  return { windowsFile: () => windowsFile };
}

function nativeClipboard(overrides: Partial<ClipboardModule> = {}): ClipboardModule {
  return { hasImage: () => false, getImageBinary: async () => [], ...overrides };
}

function paste(env: NodeJS.ProcessEnv, clipboard: ClipboardModule = nativeClipboard()) {
  return readClipboardMedia({ env, platform: 'linux', clipboard });
}

function image(bytes: Uint8Array, mimeType: string) {
  return { kind: 'image', bytes: expect.toSatisfy((value: Uint8Array) => Buffer.from(value).equals(bytes)), mimeType };
}

describe('pasting on Linux', () => {
  it.each([
    { desktop: 'Wayland', env: WAYLAND, tool: 'wlPaste' },
    { desktop: 'Wayland without wl-paste', env: WAYLAND, tool: 'xclip' },
    { desktop: 'WSL with a Linux clipboard', env: WSL, tool: 'xclip' },
  ])('pastes a copied picture on $desktop, as PNG when several formats are offered', async ({ env, tool }) => {
    installTools({
      [tool]: { 'text/html': '<img>', 'image/bmp': 'bitmap', 'image/jpeg': 'jpeg bytes', 'image/png;charset=utf-8': PICTURE },
    });

    await expect(paste(env)).resolves.toEqual(image(PICTURE, 'image/png'));
  });

  it('still finds the picture when xclip cannot list what the clipboard offers', async () => {
    const jpeg = Buffer.from('jpeg bytes');
    installTools({ xclip: { 'image/jpeg': jpeg }, xclipListsTargets: false });

    await expect(paste(WAYLAND)).resolves.toEqual(image(jpeg, 'image/jpeg'));
  });

  it('asks xclip when wl-paste offers a picture but hands over nothing', async () => {
    installTools({ wlPaste: { 'image/png': '' }, xclip: { 'image/png': PICTURE } });

    await expect(paste(WAYLAND)).resolves.toEqual(image(PICTURE, 'image/png'));
  });

  it.each<{ content: string; offers: Record<string, string> }>([
    { content: 'text', offers: { 'text/plain': 'hello' } },
    { content: 'a picture in a format the model cannot read', offers: { 'image/bmp': 'bitmap' } },
  ])('finds no picture when the clipboard holds $content', async ({ offers }) => {
    installTools({ wlPaste: offers, xclip: offers });

    await expect(paste(WAYLAND)).resolves.toBeNull();
  });

  it.each([
    { desktop: 'Wayland', env: WAYLAND, tool: 'wlPaste' },
    { desktop: 'WSL', env: WSL, tool: 'xclip' },
  ])('pastes the file copied in a file manager on $desktop instead of its preview', async ({ env, tool }) => {
    const video = join(dir, 'demo clip.mp4');
    writeFileSync(video, mp4Header());
    const uris = `# copied files\r\n${pathToFileURL(join(dir, 'gone.png')).href}\r\n${pathToFileURL(video).href}\r\n`;
    installTools({ [tool]: { 'image/png': PICTURE, 'text/uri-list': uris } });

    await expect(paste(env)).resolves.toEqual({
      kind: 'video',
      mimeType: 'video/mp4',
      filename: 'demo clip.mp4',
      sourcePath: video,
    });
  });

  it('takes a screenshot from the Windows clipboard on WSL and removes the temporary copy', async () => {
    const tools = installTools({ windows: PICTURE });

    await expect(paste(WSL)).resolves.toEqual(image(PICTURE, 'image/png'));
    expect(tools.windowsFile()).toMatch(/\.png$/);
    expect(existsSync(String(tools.windowsFile()))).toBe(false);
  });

  it('takes the Windows screenshot when WSLg offers it to Linux only as a bitmap', async () => {
    installTools({ wlPaste: { 'image/bmp': 'bitmap' }, xclip: {}, windows: PICTURE });

    await expect(paste({ ...WSL, ...WAYLAND, WSLENV: 'WT_SESSION:WT_PROFILE_ID' })).resolves.toEqual(image(PICTURE, 'image/png'));
    const powershell = vi.mocked(spawnSync).mock.calls.findLast(([command]) => command === 'powershell.exe');
    expect(powershell?.[2]?.env?.['WSLENV']).toBe('WT_SESSION:WT_PROFILE_ID:KIMI_WSL_CLIPBOARD_IMAGE_PATH/w');
  });

  it.each([
    { situation: 'the Windows clipboard holds no picture', windows: 'empty' as const },
    { situation: 'Windows saved an empty picture', windows: Buffer.alloc(0) },
    { situation: 'Windows programs cannot be run', windows: undefined },
  ])('finds no picture on WSL when $situation', async ({ windows }) => {
    installTools({ windows });

    await expect(paste(WSL)).resolves.toBeNull();
  });

  it('pastes a picture on X11', async () => {
    installTools({});
    const clipboard = nativeClipboard({ hasImage: () => true, getImageBinary: async () => [...PICTURE] });

    await expect(paste(X11, clipboard)).resolves.toEqual(image(PICTURE, 'image/png'));
  });

  it('pastes the picture file copied on X11, and nothing rather than its icon when the file is gone', async () => {
    installTools({});
    const picture = join(dir, 'photo.png');
    writeFileSync(picture, PICTURE);
    const copied = (path: string): ClipboardModule => nativeClipboard({
      availableFormats: () => ['text/uri-list', 'image/png'],
      getText: async () => pathToFileURL(path).href,
      hasImage: () => true,
      getImageBinary: async () => [...solidPng(1, 1)],
    });

    await expect(paste(X11, copied(picture))).resolves.toEqual(image(PICTURE, 'image/png'));
    await expect(paste(X11, copied(join(dir, 'gone.png')))).resolves.toBeNull();
  });
});
