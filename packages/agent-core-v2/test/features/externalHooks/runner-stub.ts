import { Event } from '#/_base/event';
import type { ILogService } from '#/_base/log/log';
import type { IBootstrapService } from '#/app/bootstrap/bootstrap';
import type { IConfigService } from '#/app/config/config';
import {
  EMPTY_MANAGED_POLICY,
  type IManagedPolicyService,
} from '#/app/managedPolicy/managedPolicy';
import type { IPluginService } from '#/app/plugin/plugin';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { ExternalHooksRunnerService } from '#/features/externalHooks/app/externalHooksRunnerService';
import { HOOKS_SECTION } from '#/features/externalHooks/configSection';
import type { HookDef } from '#/features/externalHooks/internal/types';
import { HostProcessService } from '#/os/backends/host/hostProcessService';

import { stubLog } from '../../_base/log/stubs';

export function makeHookRunner(
  hooks: readonly HookDef[],
  options: {
    cwd?: string;
    log?: ILogService;
    telemetry?: ITelemetryService;
    pluginHooks?: readonly HookDef[];
    managedPluginHooks?: readonly HookDef[];
    managedPolicy?: IManagedPolicyService;
    onTriggered?: (event: string, target: string, count: number) => void;
    onResolved?: (
      event: string,
      target: string,
      action: string,
      reason: string | undefined,
      durationMs: number,
    ) => void;
    config?: Partial<IConfigService>;
    plugins?: Partial<IPluginService>;
  } = {},
): ExternalHooksRunnerService {
  return new ExternalHooksRunnerService(
    {
      _serviceBrand: undefined,
      ready: Promise.resolve(),
      onDidSectionChange: Event.None,
      get: (section: string) => (section === HOOKS_SECTION ? hooks : undefined),
      ...options.config,
    } as unknown as IConfigService,
    {
      _serviceBrand: undefined,
      enabledHooks: async () => options.pluginHooks ?? [],
      enabledManagedHooks: () => Promise.resolve(options.managedPluginHooks ?? []),
      onDidReload: Event.None as IPluginService['onDidReload'],
      ...options.plugins,
    } as unknown as IPluginService,
    {
      _serviceBrand: undefined,
      cwd: options.cwd ?? '',
      clientIdentity: { productName: 'test', version: '0.0.0-test', platform: 'test_platform' },
    } as unknown as IBootstrapService,
    new HostProcessService(),
    options.log ?? stubLog(),
    options.managedPolicy ??
      ({
        _serviceBrand: undefined,
        ready: Promise.resolve(),
        onDidReload: Event.None,
        policy: EMPTY_MANAGED_POLICY,
        managedHooks: [],
      } as unknown as IManagedPolicyService),
    options.telemetry ?? noopTelemetryService,
    { onTriggered: options.onTriggered, onResolved: options.onResolved },
  );
}
