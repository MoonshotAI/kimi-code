import type { IConfigService } from '#/app/config/config';
import { isDangerousCommandGuardEnabled } from '#/agent/permissionRules/configSection';
import type { ResolvedToolExecutionHookContext } from '#/agent/toolExecutor/toolHooks';
import { isSensitiveFile } from '#/tool/path-access';
import type { PermissionPolicyAskObligation } from '#/agent/permissionPolicy/types';
import { makeAskObligation } from './obligation';
import { fileAccesses } from './path-utils';

export function evaluateSensitiveFileGuard(
  context: ResolvedToolExecutionHookContext,
  config: IConfigService,
): PermissionPolicyAskObligation | undefined {
  if (!isDangerousCommandGuardEnabled(config)) return undefined;
  const access = fileAccesses(context).find((fileAccess) => isSensitiveFile(fileAccess.path));
  return access === undefined
    ? undefined
    : makeAskObligation('sensitive-file-access-ask', 'guard');
}
