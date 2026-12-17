import type { AppMcpParseError, AppMcpServerConflict } from '@moonshot-ai/app-core/api';

type Translate = (key: string, params?: Record<string, unknown>) => string;

export function describeMcpParseError(error: AppMcpParseError, t: Translate): string {
  switch (error.code) {
    case 'invalid-json':
      return t('plugins.mcp.errorInvalidJson');
    case 'empty':
      return t('plugins.mcp.errorEmpty');
    case 'missing-name':
      return t('plugins.mcp.errorMissingName');
    case 'unsupported-type':
      return t('plugins.mcp.errorUnsupportedSse');
    case 'unknown-type':
      return t('plugins.mcp.errorUnknownType', { field: error.field ?? 'type' });
    case 'missing-field':
      return error.field === 'command'
        ? t('plugins.mcp.errorMissingCommandOrUrl')
        : t('plugins.mcp.errorMissingField', { field: error.field ?? '' });
    case 'invalid-value':
      if (error.field === 'type') return t('plugins.mcp.errorTypeMismatch');
      return error.field !== undefined && error.field !== ''
        ? t('plugins.mcp.errorInvalidValue', { field: error.field })
        : t('plugins.mcp.errorInvalidValueGeneric');
  }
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
