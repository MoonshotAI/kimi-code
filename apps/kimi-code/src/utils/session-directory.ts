import { statSync } from 'node:fs';
import { stat } from 'node:fs/promises';

import { t } from '#/i18n';

export interface ResumeElsewhereHint {
  readonly summary: string;
  readonly detail: string;
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export async function isDirectoryAsync(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export function resumeElsewhereHint(sessionId: string, sessionDir: string): ResumeElsewhereHint {
  return isDirectory(sessionDir)
    ? {
        summary: t('tui.statusMessages.sessionDifferentDirectory', { sessionId }),
        detail: t('tui.statusMessages.sessionDifferentDirectoryHint', { sessionDir, sessionId }),
      }
    : {
        summary: t('tui.statusMessages.sessionMissingDirectory', { sessionId }),
        detail: t('tui.statusMessages.sessionMissingDirectoryHint', { sessionDir }),
      };
}
