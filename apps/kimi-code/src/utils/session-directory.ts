import { statSync } from 'node:fs';
import { stat } from 'node:fs/promises';

import { t } from '#/tui/i18n';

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
        summary: t({
          en: `Session "${sessionId}" was created under a different directory.`,
          zh: `会话「${sessionId}」是在另一个目录下创建的。`,
        }),
        detail: process.platform === 'win32'
          ? `  pushd "${sessionDir}"\n  kimi -r ${sessionId}`
          : `  cd "${sessionDir}" && kimi -r ${sessionId}`,
      }
    : {
        summary: t({
          en: `Session "${sessionId}" was created in a directory that no longer exists.`,
          zh: `会话「${sessionId}」所在的目录已不存在。`,
        }),
        detail: `  ${sessionDir}`,
      };
}
