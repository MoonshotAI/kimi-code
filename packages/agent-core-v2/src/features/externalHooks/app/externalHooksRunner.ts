import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';
import type { HookBlockDecision, HookMatcherValue, HookResult } from '../internal/types';

export interface ExternalHooksRunnerTriggerArgs {
  readonly matcherValue?: HookMatcherValue;
  readonly inputData?: Record<string, unknown>;
  readonly signal?: AbortSignal;
  readonly cwd?: string;
  readonly sessionId?: string;
}

export interface HookExecutionError {
  readonly event: string;
  readonly sessionId?: string;
  readonly command?: string;
  readonly message: string;
}

export interface IExternalHooksRunnerService {
  readonly _serviceBrand: undefined;
  readonly ready: Promise<void>;
  settled(): Promise<void>;
  readonly onDidReload: Event<void>;
  readonly onDidHookError: Event<HookExecutionError>;
  trigger(event: string, args?: ExternalHooksRunnerTriggerArgs): Promise<HookResult[]>;
  triggerBlock(
    event: string,
    args?: ExternalHooksRunnerTriggerArgs,
  ): Promise<HookBlockDecision | undefined>;
  fireAndForgetTrigger(event: string, args?: ExternalHooksRunnerTriggerArgs): Promise<HookResult[]>;
  hasHooksFor(event: string): boolean;
}

export const IExternalHooksRunnerService: ServiceIdentifier<IExternalHooksRunnerService> =
  createDecorator<IExternalHooksRunnerService>('externalHooksRunnerService');
