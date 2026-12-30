import type { AppNotice, AppSessionWarning } from '../../core/api';
import type { AppNoticeDetail, Translator } from '../../core/contracts';

function isPathList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((path) => typeof path === 'string' && path.trim() !== '');
}

export function formatMissingDirsWarning(
  t: Translator,
  { code, severity, details }: AppSessionWarning,
): { key: string; notice: AppNotice } | undefined {
  if (!details || !isPathList(details.project_paths) || !isPathList(details.session_paths)) return;
  const project = new Set(details.project_paths);
  const session = new Set(details.session_paths);
  const paths = [...new Set([...project, ...session])];
  const [path] = paths;
  if (path === undefined) return;

  const key = JSON.stringify([code, [...project].toSorted(), [...session].toSorted()]);
  const message = project.size === 0
    ? t('warnings.missingDirs.sessionMessage')
    : session.size === 0
      ? t('warnings.missingDirs.projectMessage')
      : t('warnings.missingDirs.mixedMessage');
  if (paths.length === 1) {
    return {
      key,
      notice: {
        severity,
        title: t('warnings.missingDirs.singleTitle', { path }),
        message,
        copyLink: { url: path, label: t('warnings.missingDirs.copyPath'), copiedLabel: t('warnings.copied') },
      },
    };
  }

  const groups: AppNoticeDetail[] = [
    { label: t('warnings.missingDirs.project'), value: paths.filter((path) => !session.has(path)).join('\n') },
    { label: t('warnings.missingDirs.session'), value: paths.filter((path) => !project.has(path)).join('\n') },
    { label: t('warnings.missingDirs.both'), value: paths.filter((path) => project.has(path) && session.has(path)).join('\n') },
  ];
  return {
    key,
    notice: { severity, title: t('warnings.missingDirs.title'), message, details: groups.filter((group) => group.value) },
  };
}
