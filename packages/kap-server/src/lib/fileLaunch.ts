import { existsSync } from 'node:fs';
import path from 'node:path';

export interface LaunchCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly shell?: boolean;
  readonly windowsVerbatimArguments?: boolean;
}

export function openFileCommandFor(
  absolutePath: string,
  line?: number,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): LaunchCommand {
  const editor = resolveEditorCommand(env);
  if (editor !== undefined) {
    const target =
      supportsLineTarget(editor) && line !== undefined ? `${absolutePath}:${line}` : absolutePath;
    return editorCommand(editor, [target], platform);
  }

  switch (platform) {
    case 'darwin':
      return { command: 'open', args: [absolutePath] };
    case 'win32':
      return {
        command: 'explorer.exe',
        args: [explorerOpenArg(absolutePath)],
        windowsVerbatimArguments: true,
      };
    default:
      return { command: 'xdg-open', args: [absolutePath] };
  }
}

export function revealFileCommandFor(
  absolutePath: string,
  platform: NodeJS.Platform = process.platform,
): LaunchCommand {
  switch (platform) {
    case 'darwin':
      return { command: 'open', args: ['-R', absolutePath] };
    case 'win32':
      return {
        command: 'explorer.exe',
        args: [explorerSelectArg(absolutePath)],
        windowsVerbatimArguments: true,
      };
    default:
      return { command: 'xdg-open', args: [path.dirname(absolutePath)] };
  }
}

export type OpenInAppId = 'finder' | 'cursor' | 'vscode' | 'iterm' | 'terminal';

export const OPEN_IN_APP_IDS: readonly OpenInAppId[] = [
  'finder',
  'cursor',
  'vscode',
  'iterm',
  'terminal',
];

export interface OpenInAppOptions {
  readonly line?: number;
  readonly isDirectory?: boolean;
}

export function openInAppCommandFor(
  appId: OpenInAppId,
  absolutePath: string,
  options: OpenInAppOptions = {},
  platform: NodeJS.Platform = process.platform,
): LaunchCommand {
  switch (appId) {
    case 'vscode':
      return openInVsCodeLike('code', absolutePath, options.line, platform);
    case 'cursor':
      return openInVsCodeLike('cursor', absolutePath, options.line, platform);
    case 'finder':
      return openInFinder(absolutePath, options.isDirectory, platform);
    case 'iterm':
      return openInMacApp('iTerm', absolutePath, platform);
    case 'terminal':
      return openInMacApp('Terminal', absolutePath, platform);
  }
}

function shellForProbe(): string {
  if (process.platform === 'win32') {
    return process.env['COMSPEC'] ?? 'cmd.exe';
  }
  const configured = process.env['SHELL'];
  return configured !== undefined && configured.length > 0 ? configured : '/bin/sh';
}

function openInVsCodeLike(
  binary: string,
  absolutePath: string,
  line: number | undefined,
  platform: NodeJS.Platform,
): LaunchCommand {
  const target = line !== undefined ? `${absolutePath}:${line}` : absolutePath;
  return editorCommand(binary, line !== undefined ? ['-g', target] : [target], platform);
}

function editorCommand(
  commandLine: string,
  args: readonly string[],
  platform: NodeJS.Platform,
): LaunchCommand {
  const [command = '', ...rest] = splitCommandLine(commandLine);
  return {
    command: platform === 'win32' ? resolveWindowsProgram(command) : command,
    args: [...rest, ...args],
    shell: false,
  };
}

function splitCommandLine(value: string): string[] {
  return (value.match(/"[^"]*"|\S+/g) ?? []).map((token) =>
    token.length >= 2 && token.startsWith('"') && token.endsWith('"') ? token.slice(1, -1) : token,
  );
}

function resolveWindowsProgram(command: string): string {
  if (command.length === 0 || /[\\/]/.test(command) || /\.[A-Za-z0-9]+$/.test(command)) return command;
  const dirs = (process.env['PATH'] ?? '').split(';').filter((dir) => dir.length > 0);
  const extensions = (process.env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter((ext) => ext.length > 0);
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, `${command}${ext}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return command;
}

function openInFinder(
  absolutePath: string,
  isDirectory: boolean | undefined,
  platform: NodeJS.Platform,
): LaunchCommand {
  switch (platform) {
    case 'darwin':
      return isDirectory
        ? { command: 'open', args: [absolutePath] }
        : { command: 'open', args: ['-R', absolutePath] };
    case 'win32':
      return isDirectory
        ? { command: 'explorer.exe', args: [absolutePath] }
        : {
            command: 'explorer.exe',
            args: [explorerSelectArg(absolutePath)],
            windowsVerbatimArguments: true,
          };
    default:
      return {
        command: 'xdg-open',
        args: [isDirectory ? absolutePath : path.dirname(absolutePath)],
      };
  }
}

function openInMacApp(
  appName: string,
  absolutePath: string,
  platform: NodeJS.Platform,
): LaunchCommand {
  if (platform === 'darwin') {
    return { command: 'open', args: ['-a', appName, absolutePath] };
  }
  return openFileCommandFor(absolutePath, undefined, process.env, platform);
}

export async function launchDetached(cmd: LaunchCommand): Promise<void> {
  const shellWrapped = cmd.shell === true;
  const joined = [cmd.command, ...cmd.args].join(' ');
  const argv = shellWrapped
    ? process.platform === 'win32'
      ? [shellForProbe(), '/d', '/s', '/c', `"${joined}"`]
      : [shellForProbe(), '-c', joined]
    : [cmd.command, ...cmd.args];
  const child = Bun.spawn({
    cmd: argv,
    detached: true,
    stdio: ['ignore', 'ignore', 'ignore'],
    windowsHide: true,
    windowsVerbatimArguments: shellWrapped ? true : cmd.windowsVerbatimArguments,
  });
  child.unref();
}

function resolveEditorCommand(env: Record<string, string | undefined>): string | undefined {
  for (const key of ['KIMI_CODE_EDITOR', 'VISUAL', 'EDITOR']) {
    const value = env[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      const trimmed = value.trim();
      if (/[;|&`$\n\r]/.test(trimmed)) return undefined;
      return trimmed;
    }
  }
  return undefined;
}

function supportsLineTarget(command: string): boolean {
  const first = command.trim().split(/\s+/)[0] ?? '';
  return /(?:^|\/)(code|cursor|windsurf)(?:\.cmd|\.exe)?$/i.test(first);
}

function explorerSelectArg(absolutePath: string): string {
  const trimmed = absolutePath.replace(/\\+$/, '');
  return `/select,"${trimmed}"`;
}

function explorerOpenArg(absolutePath: string): string {
  const trimmed = absolutePath.replace(/\\+$/, '');
  return `"${trimmed}"`;
}
