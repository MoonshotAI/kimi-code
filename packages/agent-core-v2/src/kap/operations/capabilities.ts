import { ICapabilityService } from '#/app/capability/capability';
import { CapabilityErrors } from '#/app/capability/errors';
import type { CapabilityStatus } from '#/app/capability/types';
import { isError2 } from '#/errors';

import { KapError } from '../errors/kapError';
import { ErrorCode } from '../protocol/error-codes';
import type { CapabilityStatusWire, ListCapabilitiesResponse } from '../protocol/rest-capability';
import { parseActionSuffix } from './actionSuffix';
import type { KapOperationContext } from './context';

type CapabilityContext = Pick<KapOperationContext, 'core'>;

/** The built-in capabilities with how ready each one is. */
export async function listCapabilities({ core }: CapabilityContext): Promise<ListCapabilitiesResponse> {
  const capabilities = await core.accessor.get(ICapabilityService).listCapabilities();
  return { capabilities: capabilities.map(toCapabilityStatusWire) };
}

/** How ready one capability is. */
export function getCapability(
  { core }: CapabilityContext,
  { capability_id }: { readonly capability_id: string },
): Promise<CapabilityStatusWire> {
  return asCapabilityOperation(async () =>
    toCapabilityStatusWire(await core.accessor.get(ICapabilityService).getCapability(capability_id)),
  );
}

/**
 * Runs the action named after the colon in `tail`: `<id>:install` installs the
 * capability and `<id>:request-permissions` asks the system for what it needs.
 */
export async function runCapabilityAction(
  { core }: CapabilityContext,
  { tail }: { readonly tail: string },
  body?: { readonly stop_running_processes?: boolean },
): Promise<CapabilityStatusWire> {
  const parsed = parseActionSuffix({
    tail,
    allowedActions: ['install', 'request-permissions'],
    resourceLabel: 'capability',
  });
  if (parsed.kind !== 'action') {
    throw new KapError(
      ErrorCode.VALIDATION_FAILED,
      parsed.kind === 'invalid' ? parsed.reason : `unsupported action: ${tail}`,
    );
  }
  return asCapabilityOperation(async () => {
    const service = core.accessor.get(ICapabilityService);
    const capability =
      parsed.action === 'request-permissions'
        ? await service.requestCapabilityPermissions(parsed.id)
        : await service.installCapability(parsed.id, { stopRunningProcesses: body?.stop_running_processes });
    return toCapabilityStatusWire(capability);
  });
}

const PROTOCOL_CODES: Readonly<Record<string, ErrorCode>> = {
  [CapabilityErrors.codes.CAPABILITY_NOT_FOUND]: ErrorCode.CAPABILITY_NOT_FOUND,
  [CapabilityErrors.codes.CAPABILITY_UNSUPPORTED]: ErrorCode.CAPABILITY_UNSUPPORTED,
  [CapabilityErrors.codes.CAPABILITY_INSTALL_IN_PROGRESS]: ErrorCode.CAPABILITY_INSTALL_IN_PROGRESS,
};

async function asCapabilityOperation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const code = isError2(error) ? PROTOCOL_CODES[error.code] : undefined;
    if (code === undefined || !isError2(error)) throw error;
    throw new KapError(code, error.message);
  }
}

function toCapabilityStatusWire(status: CapabilityStatus): CapabilityStatusWire {
  return {
    id: status.id,
    plugin_id: status.pluginId,
    display_name: status.displayName,
    description: status.description,
    supported: status.supported,
    state: status.state,
    version: status.version,
    steps: status.steps.map((step) => ({
      id: step.id,
      state: step.state,
      detail: step.detail,
      optional: step.optional,
    })),
    install: {
      running: status.install.running,
      step: status.install.step,
      percent: status.install.percent,
      error: status.install.error,
      note: status.install.note,
      confirmation_required: status.install.confirmationRequired,
    },
    ...(status.unsupportedReason === undefined
      ? {}
      : {
          unsupported_reason:
            'minVersion' in status.unsupportedReason
              ? { code: status.unsupportedReason.code, min_version: status.unsupportedReason.minVersion }
              : { code: status.unsupportedReason.code },
        }),
  };
}
