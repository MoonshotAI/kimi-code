import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { IDisposable } from '#/_base/di/lifecycle';
import type { Event } from '#/_base/event';
import type {
  HookBlockDecision,
  HookEventType,
  HookMatcherValue,
  HookResult,
} from '../internal/types';

export const RUNTIME_JS_HOOK_TIMEOUT_MS = 3_000;

export interface RuntimeJsHookRegistrationInput {
  readonly id: string;
  readonly pluginId: string;
  readonly connectionId: string;
  readonly sessionId?: string;
  readonly event: HookEventType;
  readonly matcher?: string;
  readonly timeoutMs?: number;
  readonly invoke: (
    input: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<unknown>;
}

export interface HookExecutionInfo {
  readonly source: 'command' | 'plugin';
  readonly command?: string;
  readonly matcher?: string;
  readonly pluginId?: string;
}

export interface ExternalHooksRunnerTriggerArgs {
  readonly matcherValue?: HookMatcherValue;
  readonly inputData?: Record<string, unknown>;
  readonly signal?: AbortSignal;
  readonly cwd?: string;
  readonly sessionId?: string;
  readonly onExecuted?: (hooks: readonly HookExecutionInfo[]) => void;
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
  registerRuntimeHook?(input: RuntimeJsHookRegistrationInput): Promise<IDisposable>;
  unregisterRuntimeHook?(id: string, connectionId?: string): boolean;
  unregisterConnectionHooks?(connectionId: string): number;
  unregisterPluginHooks?(pluginId: string): number;
}

export const IExternalHooksRunnerService: ServiceIdentifier<IExternalHooksRunnerService> =
  createDecorator<IExternalHooksRunnerService>('externalHooksRunnerService');
