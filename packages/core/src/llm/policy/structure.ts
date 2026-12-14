import type { LlmRecovery, LlmRecoveryRecord } from '#/llm/policy/recovery';
import type { LlmResolver } from '#/llm/policy/resolver';
import {
  projectMessages,
  projectMessagesStrict,
  type StructureRepairOptions,
} from '#/llm/protocol/rules/structure';
import type { LlmRequest } from '#/llm/request';
import type { LlmNoticeInput, LlmNoticeSink } from '#/llm/response';

export const STRUCTURE_RECOVERY_STRATEGY = 'structure';

export interface StructurePolicyOptions extends StructureRepairOptions {
  readonly onRepair?: (notices: readonly LlmNoticeInput[]) => void;
}

export function hasStrictStructureRecovery(
  recoveries: readonly LlmRecoveryRecord[],
): boolean {
  return recoveries.some(
    (recovery) =>
      recovery.strategy === STRUCTURE_RECOVERY_STRATEGY && recovery.action === 'strict',
  );
}

function projectRequest(
  request: LlmRequest,
  strict: boolean,
  options: StructurePolicyOptions,
): LlmRequest {
  const project = strict ? projectMessagesStrict : projectMessages;
  if (options.onRepair === undefined) {
    return {
      ...request,
      content: {
        ...request.content,
        messages: project(request.content.messages, options),
      },
    };
  }
  const notices: LlmNoticeInput[] = [];
  const report: LlmNoticeSink = (notice) => {
    notices.push(notice);
    options.report?.(notice);
  };
  const messages = project(request.content.messages, { ...options, report });
  options.onRepair(notices);
  return {
    ...request,
    content: { ...request.content, messages },
  };
}

export function createStructureResolver(options: StructurePolicyOptions = {}): LlmResolver {
  return {
    id: 'structure',
    resolve: (request, control) =>
      hasStrictStructureRecovery(control.appliedRecoveries)
        ? Promise.resolve(request)
        : Promise.resolve(projectRequest(request, false, options)),
  };
}

export function createStructureRecovery(options: StructurePolicyOptions = {}): LlmRecovery {
  return {
    propose: ({ error, request: recoveryRequest, appliedRecoveries }) => {
      if (error.kind !== 'request_structure') return undefined;
      if (hasStrictStructureRecovery(appliedRecoveries)) return undefined;
      return {
        strategy: STRUCTURE_RECOVERY_STRATEGY,
        action: 'strict',
        rewrite: (request) =>
          projectRequest(
            {
              ...request,
              content: { ...request.content, messages: recoveryRequest.content.messages },
            },
            true,
            options,
          ),
      };
    },
  };
}
