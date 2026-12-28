import { type LiveRef, ref } from '#/_base/di/instantiation';
import { Disposable, type IDisposable, toDisposable } from '#/_base/di/lifecycle';
import { Emitter, type Event } from '#/_base/event';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { UI_PLUGINS_FLAG_ID } from '#/features/plugin/app/flag';
import { IPluginService } from '#/features/plugin/app/plugin';
import { normalizePluginId } from '#/features/plugin/app/types';
import { IPluginUiGovernanceService } from '#/features/plugin/app/uiGovernance';
import { ITelemetryService, noopTelemetryService } from '#/app/telemetry/telemetry';
import { Error2, ErrorCodes } from '#/errors';
import { IHostProcessService } from '#/os/interface/hostProcess';

import { HOOKS_SECTION } from '../configSection';
import type { HookDefConfig } from '../hookConfig';
import {
  type HookExecutionError,
  type HookExecutionInfo,
  IExternalHooksRunnerService,
  type ExternalHooksRunnerTriggerArgs,
  RUNTIME_JS_HOOK_TIMEOUT_MS,
  type RuntimeJsHookRegistrationInput,
} from './externalHooksRunner';
import {
  blockDecision,
  extractMatcherValueText,
  formatHookInputData,
  indexHooks,
  isSafeLinearHookMatcher,
  matchesHookPattern,
  runMatchedHooks,
} from '../internal/matchHooks';
import type { HookRunCallbacks } from '../internal/matchHooks';
import {
  HOOK_EVENT_TYPES,
  type HookBlockDecision,
  type HookDef,
  type HookResult,
} from '../internal/types';

export class ExternalHooksRunnerService extends Disposable implements IExternalHooksRunnerService {
  declare readonly _serviceBrand: undefined;

  private byEvent = new Map<string, HookDef[]>();
  private readonly runtimeHooks = new Map<
    string,
    RuntimeJsHookRegistrationInput & { readonly seq: number }
  >();
  private runtimeHookSeq = 0;
  private reloadTail: Promise<void>;
  readonly ready: Promise<void>;

  private readonly _onDidReload = this._register(new Emitter<void>());
  readonly onDidReload: Event<void> = this._onDidReload.event;

  private readonly _onDidHookError = this._register(new Emitter<HookExecutionError>());
  readonly onDidHookError: Event<HookExecutionError> = this._onDidHookError.event;

  private readonly callbacks: HookRunCallbacks;
  private readonly flagsRef: LiveRef<IFlagService> | undefined;
  private readonly governanceRef: LiveRef<IPluginUiGovernanceService> | undefined;

  constructor(
    @IConfigService private readonly config: IConfigService,
    @IPluginService private readonly plugins: IPluginService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IHostProcessService private readonly hostProcess: IHostProcessService,
    @ILogService private readonly log: ILogService,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
    @ITelemetryService private readonly telemetry: ITelemetryService = noopTelemetryService,
    @ref(IFlagService) callbacksOrFlagsRef: HookRunCallbacks | LiveRef<IFlagService> = {},
    @ref(IPluginUiGovernanceService)
    governanceRef?: LiveRef<IPluginUiGovernanceService>,
  ) {
    super();
    if (isLiveRef<IFlagService>(callbacksOrFlagsRef)) {
      this.callbacks = {};
      this.flagsRef = callbacksOrFlagsRef;
    } else {
      this.callbacks = callbacksOrFlagsRef;
      this.flagsRef = undefined;
    }
    this.governanceRef = governanceRef;
    this.ready = this.loadSafe();
    this.reloadTail = this.ready;
    this._register(
      this.plugins.onDidReload(() => {
        void this.pruneInactiveRuntimeHooks();
        void this.reloadSafe();
      }),
    );
    if (this.governance !== undefined) {
      this._register(
        this.governance.onDidChange((event) => {
          if (event.kind === 'governance' || event.kind === 'remove') {
            void this.pruneInactiveRuntimeHooks();
          }
        }),
      );
    }
    if (typeof this.flags?.onDidChangeFlags === 'function') {
      this._register(
        this.flags.onDidChangeFlags(() => {
          if (!this.flags!.enabled(UI_PLUGINS_FLAG_ID)) {
            this.clearAllRuntimeHooks();
          }
        }),
      );
    }
    if (this.config.onDidSectionChange !== undefined) {
      this._register(
        this.config.onDidSectionChange((event) => {
          if (event.domain !== HOOKS_SECTION) return;
          void this.reloadSafe();
        }),
      );
    }
    if (this.managedPolicy?.onDidReload !== undefined) {
      this._register(
        this.managedPolicy.onDidReload(() => {
          void this.reloadSafe();
        }),
      );
    }
  }

  private get flags(): IFlagService | undefined {
    return this.flagsRef?.current;
  }

  private get governance(): IPluginUiGovernanceService | undefined {
    return this.governanceRef?.current;
  }

  get summary(): Record<string, number> {
    const result: Record<string, number> = {};
    for (const [event, hooks] of this.byEvent.entries()) {
      result[event] = hooks.length;
    }
    return result;
  }

  trigger(event: string, args: ExternalHooksRunnerTriggerArgs = {}): Promise<HookResult[]> {
    try {
      return this.triggerInner(event, args).catch((error: unknown): HookResult[] => {
        this.reportFailure(event, undefined, error, args.sessionId);
        return [];
      });
    } catch (error) {
      this.reportFailure(event, undefined, error, args.sessionId);
      return Promise.resolve([]);
    }
  }

  async triggerBlock(
    event: string,
    args: ExternalHooksRunnerTriggerArgs = {},
  ): Promise<HookBlockDecision | undefined> {
    return blockDecision(event, await this.trigger(event, args));
  }

  fireAndForgetTrigger(
    event: string,
    args: ExternalHooksRunnerTriggerArgs = {},
  ): Promise<HookResult[]> {
    return this.trigger(event, args);
  }

  hasHooksFor(event: string): boolean {
    if ((this.byEvent.get(event)?.length ?? 0) > 0) return true;
    for (const hook of this.runtimeHooks.values()) {
      if (hook.event === event) return true;
    }
    return false;
  }

  async registerRuntimeHook(input: RuntimeJsHookRegistrationInput): Promise<IDisposable> {
    if (this.flags !== undefined && !this.flags.enabled(UI_PLUGINS_FLAG_ID)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        'UI plugins experimental flag "ui_plugins" is disabled',
      );
    }
    if (!(HOOK_EVENT_TYPES as readonly string[]).includes(input.event)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Unsupported hook event "${input.event}"`,
      );
    }
    if (input.matcher !== undefined && input.matcher !== '' && !isSafeLinearHookMatcher(input.matcher)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Hook matcher "${input.matcher}" is invalid or uses disallowed non-linear regular expression constructs`,
      );
    }
    const pluginId = normalizePluginId(input.pluginId.trim());
    const pluginInfo = await this.plugins.getPluginInfo({ id: pluginId });
    if (!pluginInfo.enabled || pluginInfo.state !== 'ok') {
      throw new Error2(ErrorCodes.VALIDATION_FAILED, `Plugin "${pluginId}" is not enabled`);
    }
    if (this.governance !== undefined) {
      const allowed = await this.governance.hasActiveScope(
        pluginId,
        pluginInfo.manifest?.ui,
        'hooks:register',
      );
      if (!allowed) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Plugin "${pluginId}" does not have active "hooks:register" permission`,
        );
      }
    }
    const normalized = {
      ...input,
      pluginId,
      seq: ++this.runtimeHookSeq,
    };
    this.runtimeHooks.set(normalized.id, normalized);
    this._onDidReload.fire();
    return toDisposable(() => {
      if (this.runtimeHooks.delete(normalized.id)) {
        this._onDidReload.fire();
      }
    });
  }

  unregisterRuntimeHook(id: string, connectionId?: string): boolean {
    const existing = this.runtimeHooks.get(id);
    if (existing === undefined) return false;
    if (connectionId !== undefined && existing.connectionId !== connectionId) return false;
    this.runtimeHooks.delete(id);
    this._onDidReload.fire();
    return true;
  }

  unregisterConnectionHooks(connectionId: string): number {
    let removed = 0;
    for (const [id, entry] of this.runtimeHooks) {
      if (entry.connectionId === connectionId) {
        this.runtimeHooks.delete(id);
        removed += 1;
      }
    }
    if (removed > 0) this._onDidReload.fire();
    return removed;
  }

  unregisterPluginHooks(pluginId: string): number {
    const normalized = normalizePluginId(pluginId);
    let removed = 0;
    for (const [id, entry] of this.runtimeHooks) {
      if (entry.pluginId === normalized) {
        this.runtimeHooks.delete(id);
        removed += 1;
      }
    }
    if (removed > 0) this._onDidReload.fire();
    return removed;
  }

  settled(): Promise<void> {
    return this.reloadTail;
  }

  private reportFailure(
    event: string,
    hook: HookDef | undefined,
    error: unknown,
    sessionId: string | undefined,
  ): void {
    const message = error instanceof Error ? error.message : String(error);
    this.log.warn(`hook execution failed for event ${event}: ${message}`, {
      event,
      sessionId,
      command: hook?.command,
    });
    this._onDidHookError.fire({ event, sessionId, command: hook?.command, message });
  }

  private async triggerInner(
    event: string,
    args: ExternalHooksRunnerTriggerArgs,
  ): Promise<HookResult[]> {
    await this.reloadTail;
    const normalizedArgs: ExternalHooksRunnerTriggerArgs = {
      cwd: args.cwd ?? this.bootstrap.cwd,
      ...args,
      inputData: {
        clientType: this.bootstrap.clientIdentity.platform,
        ...args.inputData,
      },
    };
    const executedCommands: HookExecutionInfo[] = [];
    const executedRuntime: HookExecutionInfo[] = [];
    let shellResults: HookResult[];
    let jsResults: HookResult[];
    try {
      [shellResults, jsResults] = await Promise.all([
        runMatchedHooks(
          this.hostProcess,
          this.byEvent,
          event,
          normalizedArgs,
          {
            onTriggered: this.callbacks.onTriggered,
            onResolved: this.callbacks.onResolved,
            onError: (failedEvent, hook, message) => {
              try {
                this.callbacks.onError?.(failedEvent, hook, message);
              } catch {}
              this.reportFailure(failedEvent, hook, message, args.sessionId);
            },
            onExecuted: (_event, hooks) => {
              for (const hook of hooks) executedCommands.push(commandHookExecution(hook));
            },
          },
        ),
        this.runMatchedRuntimeHooks(event, normalizedArgs, executedRuntime),
      ]);
    } finally {
      const executed = [...executedCommands, ...executedRuntime];
      if (executed.length > 0) {
        try {
          args.onExecuted?.(executed);
        } catch {}
      }
    }
    const results = [...shellResults, ...jsResults];
    if (results.length > 0) {
      this.telemetry.track2('external_hook_resolved', {
        event,
        action: blockDecision(event, results) === undefined ? 'allow' : 'block',
        matched_count: results.length,
        failed_count: results.filter(
          (r) => r.timedOut === true || r.errored === true || (!!r.exitCode && r.exitCode !== 2),
        ).length,
      });
    }
    return results;
  }

  private async runMatchedRuntimeHooks(
    event: string,
    args: ExternalHooksRunnerTriggerArgs,
    executed: HookExecutionInfo[],
  ): Promise<HookResult[]> {
    if (this.runtimeHooks.size === 0) return [];
    if (this.flags !== undefined && !this.flags.enabled(UI_PLUGINS_FLAG_ID)) return [];
    const policy = this.managedPolicy?.policy?.hooks;
    if (policy?.allowManagedOnly === true) return [];
    if ((policy?.disabled ?? []).includes(event as never)) return [];

    const matcherValue = extractMatcherValueText(args.matcherValue);
    const matched: Array<RuntimeJsHookRegistrationInput & { readonly seq: number }> = [];
    for (const hook of this.runtimeHooks.values()) {
      if (hook.event !== event) continue;
      if (hook.sessionId !== undefined && hook.sessionId !== args.sessionId) continue;
      if (!matchesHookPattern(hook.matcher ?? '', matcherValue)) continue;
      matched.push(hook);
    }
    if (matched.length === 0) return [];

    matched.sort((a, b) => {
      const cmp = a.pluginId.localeCompare(b.pluginId);
      return cmp !== 0 ? cmp : a.seq - b.seq;
    });

    const cwd = args.cwd ?? '';
    let currentInputData = formatHookInputData({
      hookEventName: event,
      sessionId: args.sessionId ?? '',
      cwd,
      ...args.inputData,
    });

    const results: HookResult[] = [];
    for (const hook of matched) {
      if (args.signal?.aborted === true) break;
      const singleResult = await this.invokeSingleRuntimeHook(hook, currentInputData, args.signal, () => {
        executed.push(runtimeHookExecution(hook));
      });
      results.push(singleResult);
      if (singleResult.action === 'block') {
        break;
      }
      if (singleResult.updatedInput !== undefined) {
        currentInputData = Object.assign({}, currentInputData, {
          tool_input: singleResult.updatedInput,
        });
      }
    }
    return results;
  }

  private async invokeSingleRuntimeHook(
    hook: RuntimeJsHookRegistrationInput,
    inputData: Record<string, unknown>,
    outerSignal?: AbortSignal,
    onInvoke?: () => void,
  ): Promise<HookResult> {
    if (!(await this.isRuntimeHookActive(hook.pluginId))) {
      return { action: 'allow' };
    }
    if (outerSignal?.aborted === true) {
      return { action: 'allow' };
    }

    const timeoutMs = Math.min(
      Math.max(1, hook.timeoutMs ?? RUNTIME_JS_HOOK_TIMEOUT_MS),
      RUNTIME_JS_HOOK_TIMEOUT_MS,
    );
    const timeoutController = new AbortController();
    const signal =
      outerSignal === undefined
        ? timeoutController.signal
        : AbortSignal.any([outerSignal, timeoutController.signal]);

    return new Promise<HookResult>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        const timeoutMsg = `Runtime JS hook "${hook.event}" (${hook.id}) timed out after ${timeoutMs}ms`;
        timeoutController.abort(new Error(timeoutMsg));
        this.log.warn(timeoutMsg, {
          event: hook.event,
          pluginId: hook.pluginId,
          hookId: hook.id,
        });
        void this.governance
          ?.appendDiagnostic(hook.pluginId, { kind: 'timeout', message: timeoutMsg })
          .catch(() => undefined);
        settle({ action: 'allow', timedOut: true });
      }, timeoutMs);
      timer.unref?.();

      const onAbort = (): void => {
        settle({ action: 'allow' });
      };

      const settle = (result: HookResult): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        outerSignal?.removeEventListener('abort', onAbort);
        resolve(result);
      };

      outerSignal?.addEventListener('abort', onAbort, { once: true });

      onInvoke?.();
      void hook.invoke(inputData, signal).then(
        (raw) => {
          settle(parseRuntimeJsHookOutput(raw));
        },
        (error: unknown) => {
          const msg = error instanceof Error ? error.message : String(error);
          settle({ action: 'allow', errored: true, error: msg });
        },
      );
    });
  }

  private async isRuntimeHookActive(pluginId: string): Promise<boolean> {
    try {
      const info = await this.plugins.getPluginInfo({ id: pluginId, refreshLocalModifications: false });
      if (!info.enabled || info.state !== 'ok') return false;
      if (this.governance === undefined) return true;
      return await this.governance.hasActiveScope(
        pluginId,
        info.manifest?.ui,
        'hooks:register',
      );
    } catch {
      return false;
    }
  }

  private clearAllRuntimeHooks(): void {
    if (this.runtimeHooks.size === 0) return;
    this.runtimeHooks.clear();
    this._onDidReload.fire();
  }

  private async pruneInactiveRuntimeHooks(): Promise<void> {
    if (this.runtimeHooks.size === 0) return;
    const pluginIds = new Set([...this.runtimeHooks.values()].map((h) => h.pluginId));
    for (const pluginId of pluginIds) {
      if (!(await this.isRuntimeHookActive(pluginId))) {
        this.unregisterPluginHooks(pluginId);
      }
    }
  }

  private async loadSafe(): Promise<void> {
    await this.managedPolicy?.ready;
    try {
      await this.load();
    } catch {}
  }

  private reloadSafe(): Promise<void> {
    this.reloadTail = this.reloadTail.catch(() => undefined).then(() => this.loadSafe());
    return this.reloadTail;
  }

  private async load(): Promise<void> {
    await this.managedPolicy?.ready;
    await this.config.ready;
    const policy = this.managedPolicy?.policy?.hooks;
    const disabled = new Set(policy?.disabled ?? []);
    const managedHooks = (this.managedPolicy?.managedHooks ?? []).filter(
      (hook) => !disabled.has(hook.event),
    );
    const managedPluginHooks = (await this.plugins.enabledManagedHooks()).filter(
      (hook) => !disabled.has(hook.event),
    );
    const managedLayer = [...managedHooks, ...managedPluginHooks];
    if (policy?.allowManagedOnly === true) {
      this.byEvent = indexHooks(managedLayer);
      this._onDidReload.fire();
      return;
    }
    const configured = this.config.get(HOOKS_SECTION) as readonly HookDefConfig[] | undefined;
    const pluginHooks = await this.plugins.enabledHooks();
    const userAndPlugin = [...(configured ?? []), ...pluginHooks].filter(
      (hook) => !disabled.has(hook.event),
    );
    this.byEvent = indexHooks([...managedLayer, ...userAndPlugin]);
    this._onDidReload.fire();
  }
}

function isLiveRef<T>(value: unknown): value is LiveRef<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'current' in value &&
    typeof (value as { onDidChange?: unknown }).onDidChange === 'function'
  );
}

const MAX_RECORDED_HOOK_COMMAND_LENGTH = 2_000;

function commandHookExecution(hook: HookDef): HookExecutionInfo {
  const command =
    hook.command.length > MAX_RECORDED_HOOK_COMMAND_LENGTH
      ? hook.command.slice(0, MAX_RECORDED_HOOK_COMMAND_LENGTH)
      : hook.command;
  return hook.matcher === undefined || hook.matcher === ''
    ? { source: 'command', command }
    : { source: 'command', command, matcher: hook.matcher };
}

function runtimeHookExecution(hook: RuntimeJsHookRegistrationInput): HookExecutionInfo {
  return hook.matcher === undefined || hook.matcher === ''
    ? { source: 'plugin', pluginId: hook.pluginId }
    : { source: 'plugin', pluginId: hook.pluginId, matcher: hook.matcher };
}

function isPlainHookObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

export function parseRuntimeJsHookOutput(raw: unknown): HookResult {
  if (!isPlainHookObject(raw)) {
    return { action: 'allow' };
  }
  const specific = isPlainHookObject(raw['hookSpecificOutput'])
    ? raw['hookSpecificOutput']
    : undefined;
  const message = nonEmptyText(raw['message']) ?? nonEmptyText(specific?.['message']);
  const reason =
    nonEmptyText(raw['reason']) ??
    nonEmptyText(raw['permissionDecisionReason']) ??
    nonEmptyText(specific?.['permissionDecisionReason']);

  const blocked =
    raw['action'] === 'block' ||
    raw['block'] === true ||
    raw['permissionDecision'] === 'deny' ||
    specific?.['permissionDecision'] === 'deny';

  if (blocked) {
    return {
      action: 'block',
      message: message ?? reason,
      reason,
      structuredOutput: true,
    };
  }

  const additionalContext =
    nonEmptyText(raw['additionalContext']) ?? nonEmptyText(specific?.['additionalContext']);

  const rawUpdatedInput =
    raw['updatedInput'] !== undefined ? raw['updatedInput'] : specific?.['updatedInput'];
  let updatedInput: Record<string, unknown> | undefined;
  let invalidUpdatedInput: string | undefined;
  if (rawUpdatedInput !== undefined) {
    if (isPlainHookObject(rawUpdatedInput)) updatedInput = rawUpdatedInput;
    else invalidUpdatedInput = 'updatedInput must be an object';
  }

  const rawUpdatedToolOutput =
    raw['updatedToolOutput'] !== undefined
      ? raw['updatedToolOutput']
      : specific?.['updatedToolOutput'];
  let updatedToolOutput: string | readonly unknown[] | undefined;
  let invalidUpdatedToolOutput: string | undefined;
  if (rawUpdatedToolOutput !== undefined) {
    if (typeof rawUpdatedToolOutput === 'string' || Array.isArray(rawUpdatedToolOutput)) {
      updatedToolOutput = rawUpdatedToolOutput as string | readonly unknown[];
    } else {
      invalidUpdatedToolOutput = 'updatedToolOutput must be a string or an array of content parts';
    }
  }

  const rawAppendToolOutput =
    raw['appendToolOutput'] !== undefined
      ? raw['appendToolOutput']
      : specific?.['appendToolOutput'];
  let appendToolOutput: string | undefined;
  let invalidAppendToolOutput: string | undefined;
  if (rawAppendToolOutput !== undefined && rawAppendToolOutput !== null) {
    if (typeof rawAppendToolOutput === 'string') {
      if (rawAppendToolOutput.length > 0) {
        appendToolOutput = rawAppendToolOutput;
      }
    } else {
      invalidAppendToolOutput = 'appendToolOutput must be a string';
    }
  }

  return {
    action: 'allow',
    message,
    additionalContext,
    updatedInput,
    invalidUpdatedInput,
    updatedToolOutput,
    invalidUpdatedToolOutput,
    appendToolOutput,
    invalidAppendToolOutput,
    structuredOutput: true,
  };
}
