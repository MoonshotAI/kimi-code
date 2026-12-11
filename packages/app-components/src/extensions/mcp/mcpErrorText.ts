import type { AppMcpParseError, AppMcpServerConflict } from '@moonshot-ai/app-core/api';

type Translate = (key: string, params?: Record<string, unknown>) => string;

export function describeMcpParseError(error: AppMcpParseError, t: Translate): string {
  switch (error.code) {
    case 'invalid-json':
      return t('extensions.mcp.errorInvalidJson');
    case 'empty':
      return t('extensions.mcp.errorEmpty');
    case 'missing-name':
      return t('extensions.mcp.errorMissingName');
    case 'unsupported-type':
      return t('extensions.mcp.errorUnsupportedSse');
    case 'unknown-type':
      return t('extensions.mcp.errorUnknownType', { field: error.field ?? 'type' });
    case 'missing-field':
      return error.field === 'command'
        ? t('extensions.mcp.errorMissingCommandOrUrl')
        : t('extensions.mcp.errorMissingField', { field: error.field ?? '' });
    case 'invalid-value':
      if (error.field === 'type') return t('extensions.mcp.errorTypeMismatch');
      return error.field !== undefined && error.field !== ''
        ? t('extensions.mcp.errorInvalidValue', { field: error.field })
        : t('extensions.mcp.errorInvalidValueGeneric');
  }
}

export function describeMcpConflicts(conflicts: readonly AppMcpServerConflict[], t: Translate): string {
  return conflicts
    .map((conflict) => {
      let displayName = conflict.name;
      let location: string;
      if (conflict.source === 'managed') {
        location = t('extensions.mcp.conflictManaged');
      } else if (conflict.source === 'plugin') {
        const match = /^plugin-([^:]+):(.+)$/.exec(conflict.name);
        if (match !== null) {
          location = t('extensions.mcp.conflictPlugin', { name: match[1] });
          displayName = match[2]!;
        } else {
          location = t('extensions.mcp.conflictPlugin', { name: conflict.name });
        }
      } else {
        location = conflict.scope === 'project' ? t('extensions.mcp.conflictProject') : t('extensions.mcp.conflictGlobal');
      }
      return t('extensions.mcp.conflict', { name: displayName, location });
    })
    .join('\n');
}
