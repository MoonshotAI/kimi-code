import type { Session } from '@moonshot-ai/kimi-code-sdk/lite';

import { t } from '#/tui/i18n';

type SessionWarning = Awaited<ReturnType<Session['getSessionWarnings']>>[number];

function validPaths(paths: unknown): paths is string[] {
  return Array.isArray(paths) && paths.every((path) => typeof path === 'string' && path.trim() !== '');
}

export function formatSessionWarning({ code, message, details }: SessionWarning): string {
  if (
    code !== 'additional-dirs-missing' ||
    !details ||
    !validPaths(details.project_paths) ||
    !validPaths(details.session_paths) ||
    (details.project_paths.length === 0 && details.session_paths.length === 0)
  ) {
    return t({ en: `Warning: ${message}`, zh: `警告：${message}` });
  }

  const project = new Set(details.project_paths);
  const session = new Set(details.session_paths);
  const lines: string[] = [];
  for (const path of project) {
    lines.push(
      session.has(path)
        ? t({ en: `Project and session: ${path}`, zh: `项目配置和当前会话：${path}` })
        : t({ en: `Project (local.toml): ${path}`, zh: `项目配置（local.toml）：${path}` }),
    );
  }
  for (const path of session) {
    if (!project.has(path)) lines.push(t({ en: `Current session: ${path}`, zh: `当前会话：${path}` }));
  }

  const title = t({
    en: lines.length === 1
      ? 'Warning: Skipped unavailable additional directory'
      : 'Warning: Skipped unavailable additional directories',
    zh: '警告：已跳过无法访问的附加目录',
  });
  let recovery: string;
  if (project.size === 0) {
    recovery = t({
      en: 'Still saved with this session. Kimi will retry when you resume it',
      zh: '路径仍保留在当前会话中。下次恢复会话时会重试',
    });
  } else if (session.size === 0) {
    recovery = t({
      en: 'Still listed in local.toml. Reload the project after restoring access',
      zh: '路径仍保留在 local.toml 中。恢复目录后，请重新加载项目',
    });
  } else {
    recovery = t({
      en: 'Restore access, then reload the project and resume the session',
      zh: '恢复目录后，请重新加载项目并恢复会话',
    });
  }
  return [title, ...lines, recovery].join('\n');
}
