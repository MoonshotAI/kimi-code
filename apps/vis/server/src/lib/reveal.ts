import { spawn } from 'node:child_process';

export interface RevealCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly windowsVerbatimArguments?: boolean;
}

/** Resolve the platform-specific "reveal in file manager" command for
 *  the given absolute path. Kept pure (no IO) so it can be unit-tested. */
export function revealCommandFor(
  path: string,
  platform: NodeJS.Platform = process.platform,
): RevealCommand {
  switch (platform) {
    case 'darwin':
      return { command: 'open', args: [path] };
    case 'win32':
      // `cmd /c start "" <path>` hands the path to the command shell, which
      // interprets `&`, `|`, `^`, `>` and `%` — a session directory whose name
      // contains one of those could launch an arbitrary program. Spawn
      // explorer.exe directly with the whole path as a single quoted verbatim
      // argument instead.
      return {
        command: 'explorer.exe',
        args: [explorerArg(path)],
        windowsVerbatimArguments: true,
      };
    default:
      return { command: 'xdg-open', args: [path] };
  }
}

/** Quote `path` for explorer.exe under `windowsVerbatimArguments`, trimming a
 *  trailing backslash so it cannot escape the closing quote. */
function explorerArg(path: string): string {
  return `"${path.replace(/\\+$/, '')}"`;
}

/** Spawn the OS file manager to reveal `path`. Resolves once the launcher
 *  process has started; rejects only if the launcher itself fails to
 *  spawn (missing binary etc.) — not if it later fails to find the path,
 *  since the launcher exits asynchronously after we've detached. */
export async function revealInOs(path: string): Promise<void> {
  const { command, args, windowsVerbatimArguments } = revealCommandFor(path);
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsVerbatimArguments,
    });
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve();
    });
  });
}
