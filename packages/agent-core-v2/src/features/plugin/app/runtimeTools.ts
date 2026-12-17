import { randomUUID } from 'node:crypto';

import type { ContentPart } from '@moonshot-ai/core/llm/message';

import type { CollectionView } from '#/_base/di/collection';
import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import { type IDisposable, toDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { Emitter, type Event } from '#/_base/event';
import { abortable } from '#/_base/utils/abort';
import { isPlainRecord } from '#/_base/utils/canonical-args';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import type { AgentCoreTool } from '#/agent/toolExecutor/toolExecutor';
import {
  contentToolReturn,
  failedContentToolReturn,
} from '#/agent/toolExecutor/toolPrepared';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IFlagService } from '#/app/flag/flag';
import { Error2, ErrorCodes } from '#/errors';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { isMcpToolName, type ToolDisclosure } from '#/tool/toolContract';
import type { ToolInputDisplay } from '#/tool/toolInputDisplay';

import { UI_PLUGINS_FLAG_ID } from './flag';
import { IPluginService } from './plugin';
import { normalizePluginId } from './types';
import { IPluginUiGovernanceService } from './uiGovernance';

const PROTECTED_BUILTIN_TOOL_NAMES: ReadonlySet<string> = new Set([
  'Read',
  'ReadMediaFile',
  'Write',
  'Edit',
  'Bash',
  'Grep',
  'Glob',
  'Agent',
  'AgentSwarm',
  'AskUserQuestion',
  'TodoList',
  'TaskList',
  'TaskOutput',
  'TaskStop',
  'TaskWait',
  'CreateGoal',
  'GetGoal',
  'SetGoalBudget',
  'UpdateGoal',
  'CronCreate',
  'CronDelete',
  'CronList',
  'ExitPlanMode',
  'FetchURL',
  'WebSearch',
  'NotifyUser',
  'Skill',
  'select_tools',
]);

const DEFAULT_PLUGIN_TOOL_TIMEOUT_MS = 60_000;

export interface PluginRuntimeToolResult {
  readonly output: string | readonly ContentPart[];
  readonly isError?: boolean;
}

export interface PluginRuntimeToolCallRequest {
  readonly callId: string;
  readonly pluginId: string;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly sessionId: string;
  readonly agentId: string;
}

export interface PluginRuntimeToolPresentation {
  readonly label?: string;
  readonly summary?: string;
}

export interface RegisterPluginRuntimeToolInput {
  readonly connectionId: string;
  readonly pluginId: string;
  readonly sessionId?: string;
  readonly name: string;
  readonly overwrite?: boolean;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly disclosure?: ToolDisclosure;
  readonly hasPresent?: boolean;
  readonly present?: (args: Record<string, unknown>) => PluginRuntimeToolPresentation | undefined;
  readonly timeoutMs?: number;
  readonly execute: (
    request: PluginRuntimeToolCallRequest,
    signal: AbortSignal,
  ) => Promise<PluginRuntimeToolResult>;
}

export interface PluginRuntimeToolEntry {
  readonly registrationId: string;
  readonly connectionId: string;
  readonly pluginId: string;
  readonly sessionId?: string;
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly disclosure: ToolDisclosure;
  readonly hasPresent: boolean;
  readonly present?: (args: Record<string, unknown>) => PluginRuntimeToolPresentation | undefined;
  readonly timeoutMs: number;
  readonly execute: (
    request: PluginRuntimeToolCallRequest,
    signal: AbortSignal,
  ) => Promise<PluginRuntimeToolResult>;
}

export interface PluginRuntimeToolsChangedEvent {
  readonly sessionId?: string;
}

export interface IPluginRuntimeToolService {
  readonly _serviceBrand: undefined;
  readonly onDidChange: Event<PluginRuntimeToolsChangedEvent>;

  registerTool(input: RegisterPluginRuntimeToolInput): Promise<IDisposable>;
  unregisterTool(input: {
    readonly connectionId?: string;
    readonly pluginId: string;
    readonly sessionId?: string;
    readonly name: string;
  }): boolean;
  unregisterConnectionTools(connectionId: string): number;
  unregisterPluginTools(pluginId: string): number;
  listForSession(sessionId: string): readonly PluginRuntimeToolEntry[];
  listAll(): readonly PluginRuntimeToolEntry[];
  isHostToolReservedInAnyAgent(name: string): boolean;
  registerHostToolProbe(probe: (name: string) => boolean): IDisposable;
  executeEntry(
    entry: PluginRuntimeToolEntry,
    request: PluginRuntimeToolCallRequest,
    signal: AbortSignal,
  ): Promise<PluginRuntimeToolResult>;
}

export const IPluginRuntimeToolService: ServiceIdentifier<IPluginRuntimeToolService> =
  createDecorator<IPluginRuntimeToolService>('pluginRuntimeToolService');

export class PluginRuntimeToolService extends Service implements IPluginRuntimeToolService {
  declare readonly _serviceBrand: undefined;

  private readonly entries = new Map<string, PluginRuntimeToolEntry>();
  private readonly hostToolProbes = new Set<(name: string) => boolean>();
  private readonly onDidChangeEmitter = this._register(
    new Emitter<PluginRuntimeToolsChangedEvent>(),
  );
  readonly onDidChange: Event<PluginRuntimeToolsChangedEvent> = this.onDidChangeEmitter.event;

  constructor(
    @IFlagService private readonly flags: IFlagService,
    @IPluginService private readonly plugins: IPluginService,
    @IPluginUiGovernanceService private readonly governance: IPluginUiGovernanceService,
    @AgentToolContribution
    private readonly toolContributions?: CollectionView<AgentToolContribution>,
  ) {
    super();
    this._register(
      this.plugins.onDidReload(() => {
        void this.pruneInactivePlugins();
      }),
    );
    this._register(
      this.governance.onDidChange((event) => {
        if (event.kind === 'governance' || event.kind === 'remove') {
          void this.pruneInactivePlugins();
        }
      }),
    );
    if (typeof this.flags.onDidChangeFlags === 'function') {
      this._register(
        this.flags.onDidChangeFlags(() => {
          if (!this.flags.enabled(UI_PLUGINS_FLAG_ID)) {
            this.clearAllEntries();
          }
        }),
      );
    }
  }

  async registerTool(input: RegisterPluginRuntimeToolInput): Promise<IDisposable> {
    if (!this.flags.enabled(UI_PLUGINS_FLAG_ID)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        'UI plugins experimental flag "ui_plugins" is disabled',
      );
    }

    const pluginId = normalizePluginId(input.pluginId.trim());
    const name = input.name.trim();
    if (name.length === 0 || !/^[A-Za-z0-9_.:-]+$/.test(name)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Invalid dynamic plugin tool name "${input.name}"`,
      );
    }

    if (this.isBuiltinOrProtectedToolName(name) || this.isHostToolReservedInAnyAgent(name)) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${pluginId}" cannot register or overwrite built-in/host tool "${name}"`,
        { details: { pluginId, toolName: name } },
      );
    }

    const pluginInfo = await this.plugins.getPluginInfo({ id: pluginId });
    if (!pluginInfo.enabled || pluginInfo.state !== 'ok') {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${pluginId}" is not enabled`,
        { details: { pluginId } },
      );
    }

    const allowed = await this.governance.hasActiveKimiPermission(
      pluginId,
      pluginInfo.manifest?.ui,
      'tools:register',
    );
    if (!allowed) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${pluginId}" does not have active "tools:register" permission`,
        { details: { pluginId, permission: 'tools:register' } },
      );
    }

    const conflicting = this.findOverlappingEntries(name, input.sessionId);
    for (const conflict of conflicting) {
      if (conflict.pluginId !== pluginId) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Tool "${name}" is already registered by plugin "${conflict.pluginId}" and cannot be overwritten by "${pluginId}"`,
          { details: { pluginId, existingPluginId: conflict.pluginId, toolName: name } },
        );
      }
      if (input.overwrite !== true) {
        throw new Error2(
          ErrorCodes.VALIDATION_FAILED,
          `Tool "${name}" is already registered by plugin "${pluginId}"; pass overwrite: true to replace it`,
          { details: { pluginId, toolName: name } },
        );
      }
    }

    for (const conflict of conflicting) {
      this.entries.delete(conflict.registrationId);
    }

    const registrationId = `ptool_${randomUUID()}`;
    const entry: PluginRuntimeToolEntry = {
      registrationId,
      connectionId: input.connectionId,
      pluginId,
      sessionId: input.sessionId,
      name,
      description: input.description,
      parameters: normalizeParameters(input.parameters),
      disclosure: input.disclosure ?? 'deferred',
      hasPresent: input.hasPresent === true || typeof input.present === 'function',
      present: input.present,
      timeoutMs: input.timeoutMs ?? DEFAULT_PLUGIN_TOOL_TIMEOUT_MS,
      execute: input.execute,
    };
    this.entries.set(registrationId, entry);
    this.onDidChangeEmitter.fire({ sessionId: input.sessionId });

    return toDisposable(() => {
      if (this.entries.delete(registrationId)) {
        this.onDidChangeEmitter.fire({ sessionId: entry.sessionId });
      }
    });
  }

  unregisterTool(input: {
    readonly connectionId?: string;
    readonly pluginId: string;
    readonly sessionId?: string;
    readonly name: string;
  }): boolean {
    const pluginId = normalizePluginId(input.pluginId.trim());
    let removed = false;
    for (const [id, entry] of this.entries) {
      if (entry.pluginId !== pluginId || entry.name !== input.name) continue;
      if (input.connectionId !== undefined && entry.connectionId !== input.connectionId) continue;
      if (input.sessionId !== undefined && entry.sessionId !== input.sessionId) continue;
      this.entries.delete(id);
      removed = true;
    }
    if (removed) {
      this.onDidChangeEmitter.fire({ sessionId: input.sessionId });
    }
    return removed;
  }

  unregisterConnectionTools(connectionId: string): number {
    let count = 0;
    for (const [id, entry] of this.entries) {
      if (entry.connectionId === connectionId) {
        this.entries.delete(id);
        count += 1;
      }
    }
    if (count > 0) {
      this.onDidChangeEmitter.fire({});
    }
    return count;
  }

  unregisterPluginTools(pluginId: string): number {
    const normalized = normalizePluginId(pluginId);
    let count = 0;
    for (const [id, entry] of this.entries) {
      if (entry.pluginId === normalized) {
        this.entries.delete(id);
        count += 1;
      }
    }
    if (count > 0) {
      this.onDidChangeEmitter.fire({});
    }
    return count;
  }

  listForSession(sessionId: string): readonly PluginRuntimeToolEntry[] {
    const byName = new Map<string, PluginRuntimeToolEntry>();
    for (const entry of this.entries.values()) {
      if (entry.sessionId === undefined) {
        byName.set(entry.name, entry);
      }
    }
    for (const entry of this.entries.values()) {
      if (entry.sessionId === sessionId) {
        byName.set(entry.name, entry);
      }
    }
    return [...byName.values()].toSorted((a, b) => a.name.localeCompare(b.name));
  }

  listAll(): readonly PluginRuntimeToolEntry[] {
    return [...this.entries.values()];
  }

  isHostToolReservedInAnyAgent(name: string): boolean {
    for (const probe of this.hostToolProbes) {
      if (probe(name)) return true;
    }
    return false;
  }

  registerHostToolProbe(probe: (name: string) => boolean): IDisposable {
    this.hostToolProbes.add(probe);
    return toDisposable(() => {
      this.hostToolProbes.delete(probe);
    });
  }

  async executeEntry(
    entry: PluginRuntimeToolEntry,
    request: PluginRuntimeToolCallRequest,
    signal: AbortSignal,
  ): Promise<PluginRuntimeToolResult> {
    if (!this.flags.enabled(UI_PLUGINS_FLAG_ID)) {
      return {
        output: `Plugin tool "${entry.name}" cannot run because "ui_plugins" is disabled.`,
        isError: true,
      };
    }
    const current = this.entries.get(entry.registrationId);
    if (current === undefined) {
      return {
        output: `Plugin tool "${entry.name}" is no longer registered.`,
        isError: true,
      };
    }
    let pluginInfo;
    try {
      pluginInfo = await this.plugins.getPluginInfo({ id: entry.pluginId });
    } catch {
      return {
        output: `Plugin "${entry.pluginId}" is no longer installed.`,
        isError: true,
      };
    }
    if (!pluginInfo.enabled || pluginInfo.state !== 'ok') {
      return {
        output: `Plugin "${entry.pluginId}" is disabled.`,
        isError: true,
      };
    }
    const allowed = await this.governance.hasActiveKimiPermission(
      entry.pluginId,
      pluginInfo.manifest?.ui,
      'tools:register',
    );
    if (!allowed) {
      return {
        output: `Plugin "${entry.pluginId}" does not have active "tools:register" permission.`,
        isError: true,
      };
    }

    const timeoutController = new AbortController();
    const timer = setTimeout(() => {
      timeoutController.abort(
        new Error(`Plugin tool "${entry.name}" timed out after ${entry.timeoutMs}ms`),
      );
    }, entry.timeoutMs);
    timer.unref?.();

    const combinedSignal = AbortSignal.any([signal, timeoutController.signal]);
    try {
      return await abortable(entry.execute(request, combinedSignal), combinedSignal);
    } catch (error) {
      if (signal.aborted) throw error;
      return {
        output: error instanceof Error ? error.message : String(error),
        isError: true,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private isBuiltinOrProtectedToolName(name: string): boolean {
    if (isMcpToolName(name)) return true;
    const lower = name.toLowerCase();
    for (const builtin of PROTECTED_BUILTIN_TOOL_NAMES) {
      if (builtin === name || builtin.toLowerCase() === lower) return true;
    }
    for (const contrib of this.toolContributions?.items ?? []) {
      if (contrib.options.name === name || contrib.options.name.toLowerCase() === lower) {
        return true;
      }
    }
    return false;
  }

  private findOverlappingEntries(
    name: string,
    sessionId: string | undefined,
  ): PluginRuntimeToolEntry[] {
    const out: PluginRuntimeToolEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.name !== name) continue;
      if (
        sessionId === undefined ||
        entry.sessionId === undefined ||
        entry.sessionId === sessionId
      ) {
        out.push(entry);
      }
    }
    return out;
  }

  private clearAllEntries(): void {
    if (this.entries.size === 0) return;
    this.entries.clear();
    this.onDidChangeEmitter.fire({});
  }

  private async pruneInactivePlugins(): Promise<void> {
    if (this.entries.size === 0) return;
    const pluginIds = new Set([...this.entries.values()].map((e) => e.pluginId));
    for (const pluginId of pluginIds) {
      let keep = false;
      try {
        const info = await this.plugins.getPluginInfo({ id: pluginId });
        if (info.enabled && info.state === 'ok') {
          keep = await this.governance.hasActiveKimiPermission(
            pluginId,
            info.manifest?.ui,
            'tools:register',
          );
        }
      } catch {
        keep = false;
      }
      if (!keep) {
        this.unregisterPluginTools(pluginId);
      }
    }
  }
}

function normalizeParameters(parameters: Record<string, unknown>): Record<string, unknown> {
  if (parameters['type'] !== undefined) return structuredClone(parameters);
  return {
    ...structuredClone(parameters),
    type: 'object',
    properties: structuredClone(parameters['properties'] ?? {}),
  };
}

export interface IAgentPluginRuntimeToolService {
  readonly _serviceBrand: undefined;
  sync(): void;
}

export const IAgentPluginRuntimeToolService: ServiceIdentifier<IAgentPluginRuntimeToolService> =
  createDecorator<IAgentPluginRuntimeToolService>('agentPluginRuntimeToolService');

interface MountedPluginTool {
  readonly registrationId: string;
  readonly disposable: IDisposable;
}

export class AgentPluginRuntimeToolService
  extends Service
  implements IAgentPluginRuntimeToolService
{
  declare readonly _serviceBrand: undefined;

  private readonly mounted = new Map<string, MountedPluginTool>();

  constructor(
    @IPluginRuntimeToolService private readonly runtimeTools: IPluginRuntimeToolService,
    @IAgentToolRegistryService private readonly registry: IAgentToolRegistryService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionContext private readonly sessionContext: ISessionContext,
  ) {
    super();
    this._register(
      this.runtimeTools.registerHostToolProbe((name) => {
        if (this.mounted.has(name)) return false;
        return this.registry.resolve(name) !== undefined || this.registry.isReserved(name);
      }),
    );
    this._register({
      dispose: () => {
        for (const item of this.mounted.values()) {
          item.disposable.dispose();
        }
        this.mounted.clear();
      },
    });
    this.sync();
    this._register(
      this.runtimeTools.onDidChange((event) => {
        if (event.sessionId !== undefined && event.sessionId !== this.sessionContext.sessionId) {
          return;
        }
        this.sync();
      }),
    );
    this._register(
      this.loop.addLoopHook({
        id: 'pluginRuntimeTools',
        point: 'step.starting',
        hook: () => {
          this.sync();
        },
      }),
    );
  }

  sync(): void {
    const desired = this.runtimeTools.listForSession(this.sessionContext.sessionId);
    const desiredByName = new Map(desired.map((entry) => [entry.name, entry]));

    for (const [name, current] of this.mounted) {
      const target = desiredByName.get(name);
      if (target === undefined || target.registrationId !== current.registrationId) {
        current.disposable.dispose();
        this.mounted.delete(name);
        this.loop.removeActiveTool(name);
      }
    }

    for (const entry of desired) {
      if (this.mounted.has(entry.name)) {
        this.loop.addActiveTool(entry.name);
        continue;
      }
      if (this.registry.resolve(entry.name) !== undefined || this.registry.isReserved(entry.name)) {
        continue;
      }
      const executable = this.createExecutableTool(entry);
      const disposable = this.registry.register(executable, {
        source: 'user',
        disclosure: entry.disclosure,
      });
      this.mounted.set(entry.name, {
        registrationId: entry.registrationId,
        disposable,
      });
      this.loop.addActiveTool(entry.name);
    }
  }

  private createExecutableTool(entry: PluginRuntimeToolEntry): AgentCoreTool {
    return {
      name: entry.name,
      description: entry.description,
      parameters: entry.parameters,
      prepare: (ctx) => {
        const args = isPlainRecord(ctx.args) ? ctx.args : {};
        const presentation = entry.present?.(args);
        const summary =
          presentation?.summary ??
          presentation?.label ??
          `${entry.pluginId}:${entry.name}`;
        const display: ToolInputDisplay = {
          kind: 'generic',
          summary,
          detail: args,
        };
        return {
          type: 'execute',
          prepared: {
            approvalRule: entry.name,
            description: presentation?.label ?? `Run plugin tool ${entry.name}`,
            display,
          },
        };
      },
      execute: async (ctx) => {
        const args = isPlainRecord(ctx.args) ? ctx.args : {};
        const result = await this.runtimeTools.executeEntry(
          entry,
          {
            callId: ctx.call.id,
            pluginId: entry.pluginId,
            toolName: entry.name,
            args,
            sessionId: this.sessionContext.sessionId,
            agentId: this.scopeContext.agentId,
          },
          ctx.signal,
        );
        if (result.isError === true) {
          return failedContentToolReturn(
            result.output,
            `Plugin tool "${entry.name}" returned an error.`,
          );
        }
        ctx.set({ isError: false });
        return contentToolReturn(result.output);
      },
    };
  }
}
