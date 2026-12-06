import { Disposable } from "#/_base/di/lifecycle";
import { Emitter, type Event } from "#/_base/event";
import { ILogService } from "#/_base/log/log";
import { IBootstrapService } from "#/app/bootstrap/bootstrap";
import { IConfigService } from "#/app/config/config";
import { IManagedPolicyService } from "#/app/managedPolicy/managedPolicy";
import { IPluginService } from "#/app/plugin/plugin";
import { ITelemetryService, noopTelemetryService } from "#/app/telemetry/telemetry";
import { IHostProcessService } from "#/os/interface/hostProcess";
import { HOOKS_SECTION, type HookDefConfig } from "../configSection";
import { blockDecision, indexHooks, runMatchedHooks } from "../internal/matchHooks";
import type { HookRunCallbacks } from "../internal/matchHooks";
import type { HookBlockDecision, HookDef, HookResult } from "../internal/types";
import { type HookExecutionError, IExternalHooksRunnerService, type ExternalHooksRunnerTriggerArgs } from "./externalHooksRunner";

export class ExternalHooksRunnerService extends Disposable implements IExternalHooksRunnerService {
  declare readonly _serviceBrand: undefined;

  private byEvent = new Map<string, HookDef[]>();
  private reloadTail: Promise<void>;
  readonly ready: Promise<void>;

  private readonly _onDidReload = this._register(new Emitter<void>());
  readonly onDidReload: Event<void> = this._onDidReload.event;

  private readonly _onDidHookError = this._register(new Emitter<HookExecutionError>());
  readonly onDidHookError: Event<HookExecutionError> = this._onDidHookError.event;

  constructor(
    @IConfigService private readonly config: IConfigService,
    @IPluginService private readonly plugins: IPluginService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IHostProcessService private readonly hostProcess: IHostProcessService,
    @ILogService private readonly log: ILogService,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
    @ITelemetryService private readonly telemetry: ITelemetryService = noopTelemetryService,
    private readonly callbacks: HookRunCallbacks = {},
  ) {
    super();
    this.ready = this.loadSafe();
    this.reloadTail = this.ready;
    this._register(
      this.plugins.onDidReload(() => {
        void this.reloadSafe();
      }),
    );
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
    try {
      return blockDecision(event, await this.triggerInner(event, args, true));
    } catch (error) {
      return {
        block: true,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  fireAndForgetTrigger(
    event: string,
    args: ExternalHooksRunnerTriggerArgs = {},
  ): Promise<HookResult[]> {
    try {
      return this.trigger(event, args).catch((): HookResult[] => []);
    } catch {
      return Promise.resolve([]);
    }
  }

  hasHooksFor(event: string): boolean {
    return (this.byEvent.get(event)?.length ?? 0) > 0;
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
    failClosed = false,
  ): Promise<HookResult[]> {
    await this.reloadTail;
    const results = await runMatchedHooks(
      this.hostProcess,
      this.byEvent,
      event,
      {
        cwd: args.cwd ?? this.bootstrap.cwd,
        ...args,
        inputData: {
          clientType: this.bootstrap.clientIdentity.platform,
          ...args.inputData,
        },
      },
      {
        onTriggered: this.callbacks.onTriggered,
        onResolved: this.callbacks.onResolved,
        onError: (failedEvent, hook, message) => {
          try {
            this.callbacks.onError?.(failedEvent, hook, message);
          } catch {}
          this.reportFailure(failedEvent, hook, message, args.sessionId);
        },
      },
      failClosed,
    );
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

  private async loadSafe(): Promise<void> {
    await this.managedPolicy?.ready;
    try {
      await this.load();
    } catch {}
  }

  private reloadSafe(): Promise<void> {
    this.reloadTail = this.reloadTail.catch(() => {}).then(() => this.loadSafe());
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
