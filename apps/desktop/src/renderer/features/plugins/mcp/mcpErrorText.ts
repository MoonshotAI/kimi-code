import type { AppMcpServerConflict } from '../../../core/api';

type Translate = (key: string, params?: Record<string, unknown>) => string;

export function describeMcpTestReason(message: string, t: Translate): string {
  if (/not found|\b404\b/i.test(message)) return t('plugins.mcp.testReasonNotFound');
  if (/timed?\s*out|timeout/i.test(message)) return t('plugins.mcp.testReasonTimeout');
  if (/unauthorized|forbidden|\b401\b|\b403\b/i.test(message)) return t('plugins.mcp.testReasonUnauthorized');
  return message;
}

export function describeMcpConflicts(conflicts: readonly AppMcpServerConflict[], t: Translate): string {
  return conflicts
    .map((conflict) => {
      let displayName = conflict.name;
      let location: string;
      if (conflict.source === 'managed') {
        location = t('plugins.mcp.conflictManaged');
      } else if (conflict.source === 'plugin') {
        const match = /^plugin-([^:]+):(.+)$/.exec(conflict.name);
        if (match !== null) {
          location = t('plugins.mcp.conflictPlugin', { name: match[1] });
          displayName = match[2]!;
        } else {
          location = t('plugins.mcp.conflictPlugin', { name: conflict.name });
        }
      } else {
        location = conflict.scope === 'project' ? t('plugins.mcp.conflictProject') : t('plugins.mcp.conflictGlobal');
      }
      return t('plugins.mcp.conflict', { name: displayName, location });
    })
    .join('\n');
}
