import { commandStatus, ensureKimiCommand } from '../../../scripts/postinstall/takeover.mjs';
import { detectNativeInstall } from '../update/source';

export async function checkKimiPath(
  entry: string | undefined, path: string, fix: boolean, shellCommand?: string, shellBackup?: string,
): Promise<string> {
  if (process.platform === 'win32' || detectNativeInstall() || !entry) {
    throw new Error('Run doctor path from the npm installation on macOS or Linux.');
  }
  return commandStatus(ensureKimiCommand(entry, path, { fix, shellCommand, shellBackup }), shellCommand === undefined);
}
