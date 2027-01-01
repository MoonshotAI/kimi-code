import { afterEach, expect, it, vi } from 'vitest';

import { canOpenExternalBrowser, openUrl } from '#/utils/open-url';
import { execFile } from 'node:child_process';
import { resolveCommandPath } from '#/utils/process/resolve-command';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));
vi.mock('#/utils/process/resolve-command', () => ({ resolveCommandPath: vi.fn() }));

const WINDOWS_SCRIPT =
  'try { Start-Process -FilePath $env:KIMI_CODE_OPEN_URL -ErrorAction Stop } catch { exit 1 }';

function windowsCall(): {
  file: string;
  args: string[];
  options: { windowsHide?: boolean; env?: NodeJS.ProcessEnv };
} {
  const call = vi.mocked(execFile).mock.calls[0]!;
  return {
    file: call[0] as string,
    args: call[1] as string[],
    options: call[2] as { windowsHide?: boolean; env?: NodeJS.ProcessEnv },
  };
}

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it.each([
  ['darwin', 'open', []],
  ['linux', 'xdg-open', []],
])('opens URLs as one argument on %s using an absolute executable', (platform, command, args) => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform as NodeJS.Platform);
  vi.mocked(resolveCommandPath).mockReturnValue(`/system/${command}`);
  const url = 'kimi-code://open?root=%2Ftmp%2Fa%25NAME%25%26b&new=1';
  openUrl(url);
  expect(resolveCommandPath).toHaveBeenCalledWith(command);
  expect(execFile).toHaveBeenCalledWith(`/system/${command}`, [...args, url], { windowsHide: true }, expect.any(Function));
});

it('reports a missing opener without spawning a bare command', () => {
  vi.mocked(resolveCommandPath).mockReturnValue(undefined);
  const onError = vi.fn();
  openUrl('kimi-code://open?root=/tmp', onError);
  expect(onError).toHaveBeenCalledWith(expect.any(Error));
  expect(execFile).not.toHaveBeenCalled();
});

it('reports OS opener failures', () => {
  vi.mocked(resolveCommandPath).mockReturnValue('/system/open');
  const onError = vi.fn();
  openUrl('kimi-code://open?root=/tmp', onError);
  const callback = vi.mocked(execFile).mock.calls[0]![3] as (error: Error) => void;
  const error = new Error('no scheme handler');
  callback(error);
  expect(onError).toHaveBeenCalledWith(error);
});

it('uses a fixed PowerShell script and passes the URL through the child environment on Windows', () => {
  vi.stubEnv('KIMI_CODE_OPEN_URL', undefined);
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  vi.mocked(resolveCommandPath).mockReturnValue('/system/powershell.exe');
  const url = 'https://example.com/open?next=C%3A%5Ctest&new=1';
  openUrl(url);
  expect(resolveCommandPath).toHaveBeenCalledWith('powershell.exe');
  const call = windowsCall();
  expect(call.file).toBe('/system/powershell.exe');
  expect(call.args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  expect(Buffer.from(call.args[3]!, 'base64').toString('utf16le')).toBe(WINDOWS_SCRIPT);
  expect(call.options.windowsHide).toBe(true);
  expect(call.options.env?.['KIMI_CODE_OPEN_URL']).toBe(url);
  expect(process.env['KIMI_CODE_OPEN_URL']).toBeUndefined();
});

it.each([
  'https://docs.example.com/’;notepad;}catch{}#',
  'https://docs.example.com/‘curly-left’',
  'https://docs.example.com/‚low-quote‚',
  'https://docs.example.com/‛high-reversed‛',
  'https://docs.example.com/a\'b"c$d`e; f',
  'http://127.0.0.1:8080/path?q=’;echo pwned;#&x=1',
])('passes special characters verbatim only via environment on win32: %s', (url) => {
  vi.stubEnv('KIMI_CODE_OPEN_URL', undefined);
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  vi.mocked(resolveCommandPath).mockReturnValue('/system/powershell.exe');
  const onError = vi.fn();
  openUrl(url, onError);
  expect(onError).not.toHaveBeenCalled();
  expect(execFile).toHaveBeenCalledTimes(1);
  const call = windowsCall();
  const script = Buffer.from(call.args[3]!, 'base64').toString('utf16le');
  expect(script).toBe(WINDOWS_SCRIPT);
  expect(script).not.toContain(url);
  expect(script).toContain('$env:KIMI_CODE_OPEN_URL');
  expect(call.options.windowsHide).toBe(true);
  expect(call.options.env?.['KIMI_CODE_OPEN_URL']).toBe(url);
  expect(process.env['KIMI_CODE_OPEN_URL']).toBeUndefined();
});

it('preserves an existing parent KIMI_CODE_OPEN_URL value after opening on win32', () => {
  vi.stubEnv('KIMI_CODE_OPEN_URL', 'original-parent-value');
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  vi.mocked(resolveCommandPath).mockReturnValue('/system/powershell.exe');
  openUrl('https://example.com/’;notepad;#');
  expect(windowsCall().options.env?.['KIMI_CODE_OPEN_URL']).toBe('https://example.com/’;notepad;#');
  expect(process.env['KIMI_CODE_OPEN_URL']).toBe('original-parent-value');
});

it.each([
  ['darwin', 'open'],
  ['linux', 'xdg-open'],
])('opens http, https, and mailto links as one argument on %s', (platform, command) => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue(platform as NodeJS.Platform);
  vi.mocked(resolveCommandPath).mockReturnValue(`/trusted/${command}`);
  for (const url of ['https://example.com/docs?a=1&b=2', 'http://localhost:3000/', 'mailto:a@b.com']) {
    vi.mocked(execFile).mockClear();
    const onError = vi.fn();
    openUrl(url, onError);
    expect(onError).not.toHaveBeenCalled();
    expect(resolveCommandPath).toHaveBeenLastCalledWith(command);
    expect(execFile).toHaveBeenCalledWith(`/trusted/${command}`, [url], { windowsHide: true }, expect.any(Function));
  }
});

it('opens http, https, and mailto links on win32 via fixed PowerShell code and child env', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  vi.mocked(resolveCommandPath).mockReturnValue('/trusted/powershell.exe');
  for (const url of ['https://example.com/docs?a=1&b=2', 'http://localhost:3000/', 'mailto:a@b.com']) {
    vi.mocked(execFile).mockClear();
    const onError = vi.fn();
    openUrl(url, onError);
    expect(onError).not.toHaveBeenCalled();
    expect(resolveCommandPath).toHaveBeenLastCalledWith('powershell.exe');
    expect(windowsCall().args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    expect(Buffer.from(windowsCall().args[3]!, 'base64').toString('utf16le')).toBe(WINDOWS_SCRIPT);
    expect(windowsCall().options.windowsHide).toBe(true);
    expect(windowsCall().options.env?.['KIMI_CODE_OPEN_URL']).toBe(url);
  }
});

it.each([
  'file:///C:/test',
  'file:///etc/passwd',
  'javascript:alert(1)',
  'data:text/plain,hi',
  'vbscript:msgbox(1)',
  'not-a-url',
  '/tmp/local-file',
  'https://example.com/a\nb',
  'https://example.com/a\rb',
  'https://example.com/\x07bell',
  'https://example.com/\tpath',
  'https://example.com/\u0000null',
])('rejects non-whitelisted schemes, missing schemes, and control characters without spawning: %j', (url) => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
  vi.mocked(resolveCommandPath).mockReturnValue('/system/xdg-open');
  const onError = vi.fn();
  expect(() => openUrl(url)).not.toThrow();
  expect(execFile).not.toHaveBeenCalled();
  openUrl(url, onError);
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledWith(expect.any(Error));
  expect(execFile).not.toHaveBeenCalled();
});

it('also rejects dangerous schemes and control characters on win32 without spawning PowerShell', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  vi.mocked(resolveCommandPath).mockReturnValue('/system/powershell.exe');
  for (const url of ['file:///C:/test', 'javascript:alert(1)', 'data:text/plain,hi', 'https://example.com/\nstart notepad']) {
    const onError = vi.fn();
    openUrl(url, onError);
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
  }
  expect(resolveCommandPath).not.toHaveBeenCalled();
  expect(execFile).not.toHaveBeenCalled();
});

it('reports a missing PowerShell executable without spawning on win32', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  vi.mocked(resolveCommandPath).mockReturnValue(undefined);
  const onError = vi.fn();
  openUrl('https://example.com', onError);
  expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Cannot find powershell.exe' }));
  expect(execFile).not.toHaveBeenCalled();
});

it('reports PowerShell failures through onError on win32', () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  vi.mocked(resolveCommandPath).mockReturnValue('/system/powershell.exe');
  const onError = vi.fn();
  openUrl('https://example.com', onError);
  const callback = vi.mocked(execFile).mock.calls[0]![3] as (error: Error) => void;
  const error = new Error('Start-Process failed');
  callback(error);
  expect(onError).toHaveBeenCalledWith(error);
});

it.each([
  {
    label: 'macOS desktop terminal',
    platform: 'darwin' as const,
    env: {},
    cmd: 'open',
    expected: true,
  },
  {
    label: 'macOS over SSH',
    platform: 'darwin' as const,
    env: { SSH_CONNECTION: '10.0.0.1 51234 10.0.0.2 22' },
    cmd: 'open',
    expected: false,
  },
  {
    label: 'Windows desktop terminal',
    platform: 'win32' as const,
    env: {},
    cmd: 'powershell.exe',
    expected: true,
  },
  {
    label: 'Linux desktop with WAYLAND_DISPLAY',
    platform: 'linux' as const,
    env: { WAYLAND_DISPLAY: 'wayland-0' },
    cmd: 'xdg-open',
    expected: true,
  },
  {
    label: 'Linux headless without DISPLAY or WAYLAND_DISPLAY',
    platform: 'linux' as const,
    env: {},
    cmd: 'xdg-open',
    expected: false,
  },
  {
    label: 'Linux container without host browser bridge',
    platform: 'linux' as const,
    env: { DISPLAY: ':0' },
    cmd: 'xdg-open',
    containerFile: '/.dockerenv',
    expected: false,
  },
  {
    label: 'WSL with xdg-open',
    platform: 'linux' as const,
    env: { WSL_DISTRO_NAME: 'Ubuntu' },
    cmd: 'xdg-open',
    expected: true,
  },
])('canOpenExternalBrowser evaluates $label -> $expected', ({ platform, env, cmd, containerFile, expected }) => {
  expect(
    canOpenExternalBrowser({
      platform,
      env,
      resolveCommand: (name) => (name === cmd ? `/usr/bin/${name}` : undefined),
      fileExists: (path) => path === containerFile,
    }),
  ).toBe(expected);
});
