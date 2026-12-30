import { randomUUID } from 'node:crypto';

import type { ContentPart } from '@moonshot-ai/core/llm/message';

import type { CollectionView } from '#/_base/di/collection';
import { createDecorator, ref, type LiveRef, type ServiceIdentifier } from '#/_base/di/instantiation';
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
import { ISessionPluginModeService } from '../agent/pluginModeService';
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
const MAX_TEMPLATE_ARG_TEXT_LENGTH = 240;
const UNSAFE_TEMPLATE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function lookupTemplateArgValue(
  args: Readonly<Record<string, unknown>>,
  rawPath: string,
): unknown {
  if (UNSAFE_TEMPLATE_KEYS.has(rawPath)) return undefined;
  if (Object.hasOwn(args, rawPath)) return args[rawPath];
  const parts = rawPath.split('.');
  let current: unknown = args;
  for (const part of parts) {
    if (!part || UNSAFE_TEMPLATE_KEYS.has(part) || !isPlainRecord(current)) {
      return undefined;
    }
    if (!Object.hasOwn(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

function formatTemplateArgPlainText(value: unknown): string {
  if (value === undefined || value === null) return '';
  let text: string;
  if (typeof value === 'string') {
    text = value;
  } else if (typeof value === 'number' || typeof value === 'boolean') {
    text = String(value);
  } else {
    try {
      text = JSON.stringify(value) ?? '';
    } catch {
      text = '';
    }
  }
  const sanitized = text.replace(/[\u0000-\u001F\u007F]+/g, ' ').trim();
  return sanitized.length > MAX_TEMPLATE_ARG_TEXT_LENGTH
    ? `${sanitized.slice(0, MAX_TEMPLATE_ARG_TEXT_LENGTH)}…`
    : sanitized;
}

export function renderPluginToolTitleTemplate(
  template: string,
  args: Readonly<Record<string, unknown>>,
): string {
  return template
    .replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_match, rawPath: string) =>
      formatTemplateArgPlainText(lookupTemplateArgValue(args, rawPath)),
    )
    .replace(/\s+/g, ' ')
    .trim();
}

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
  readonly hasTitle?: boolean;
  readonly title?: string | ((args: Record<string, unknown>) => string | undefined);
  readonly titleTemplate?: string;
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
  readonly exposedName: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly disclosure: ToolDisclosure;
  readonly hasPresent: boolean;
  readonly hasTitle: boolean;
  readonly staticTitle?: string;
  readonly titleTemplate?: string;
  readonly title?: (args: Record<string, unknown>) => string | undefined;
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

export function sanitizePluginToolPrefix(pluginId: string): string {
  return normalizePluginId(pluginId).replace(/[^A-Za-z0-9_-]/g, '_');
}

export function disambiguatedPluginToolName(pluginId: string, rawName: string): string {
  return `${sanitizePluginToolPrefix(pluginId)}__${rawName}`;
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

    if (
      input.disclosure !== undefined &&
      input.disclosure !== 'inline' &&
      input.disclosure !== 'deferred'
    ) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Invalid dynamic plugin tool disclosure "${String(input.disclosure)}"`,
        { details: { pluginId, toolName: name } },
      );
    }

    if (this.isBuiltinOrProtectedToolName(name) || this.isHostToolReservedInAnyAgent(name)) {
      const msg = `Plugin "${pluginId}" cannot register or overwrite built-in/host tool "${name}"`;
      await this.governance
        .appendDiagnostic(pluginId, { kind: 'permission-denied', message: msg })
        .catch(() => undefined);
      throw new Error2(ErrorCodes.VALIDATION_FAILED, msg, {
        details: { pluginId, toolName: name },
      });
    }

    const disambiguated = disambiguatedPluginToolName(pluginId, name);
    if (
      this.isBuiltinOrProtectedToolName(disambiguated) ||
      this.isHostToolReservedInAnyAgent(disambiguated)
    ) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Plugin "${pluginId}" disambiguated tool name "${disambiguated}" collides with a built-in/host tool`,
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

    const allowed = await this.governance.hasActiveScope(
      pluginId,
      pluginInfo.manifest?.ui,
      'tools:register',
    );
    if (!allowed) {
      const isDeclared = (pluginInfo.manifest?.ui?.permissions?.scopes ?? []).includes(
        'tools:register',
      );
      const diagKind = isDeclared ? 'permission-unapproved' : 'permission-undeclared';
      const diagMsg = isDeclared
        ? 'tools.register: Scope "tools:register" is declared in kimi.plugin.json but not yet approved by the user in plugin settings'
        : 'tools.register: Scope "tools:register" is missing from kimi.plugin.json permissions.scopes';
      const msg = `Plugin "${pluginId}" does not have active "tools:register" permission`;
      await this.governance
        .appendDiagnostic(pluginId, { kind: diagKind, message: diagMsg })
        .catch(() => undefined);
      throw new Error2(ErrorCodes.VALIDATION_FAILED, msg, {
        details: { pluginId, permission: 'tools:register' },
      });
    }

    const samePluginConflicts = this.findSamePluginOverlappingEntries(
      pluginId,
      name,
      input.sessionId,
    );
    if (samePluginConflicts.length > 0 && input.overwrite !== true) {
      throw new Error2(
        ErrorCodes.VALIDATION_FAILED,
        `Tool "${name}" is already registered by plugin "${pluginId}"; pass overwrite: true to replace it`,
        { details: { pluginId, toolName: name } },
      );
    }

    for (const conflict of samePluginConflicts) {
      this.entries.delete(conflict.registrationId);
    }

    const registrationId = `ptool_${randomUUID()}`;
    const staticTitle =
      typeof input.title === 'string' && input.title.trim().length > 0
        ? input.title.trim()
        : undefined;
    const titleTemplate =
      typeof input.titleTemplate === 'string' && input.titleTemplate.trim().length > 0
        ? input.titleTemplate.trim()
        : undefined;
    const titleFn: ((args: Record<string, unknown>) => string | undefined) | undefined =
      typeof input.title === 'function'
        ? (args) => {
            const custom = input.title && typeof input.title === 'function' ? input.title(args) : undefined;
            if (typeof custom === 'string' && custom.trim().length > 0) return custom.trim();
            if (titleTemplate !== undefined) {
              const rendered = renderPluginToolTitleTemplate(titleTemplate, args);
              if (rendered.length > 0) return rendered;
            }
            return undefined;
          }
        : titleTemplate !== undefined
          ? (args) => {
              const rendered = renderPluginToolTitleTemplate(titleTemplate, args);
              return rendered.length > 0 ? rendered : staticTitle;
            }
          : staticTitle !== undefined
            ? staticTitle.includes('{{') && staticTitle.includes('}}')
              ? (args) => {
                  const rendered = renderPluginToolTitleTemplate(staticTitle, args);
                  return rendered.length > 0 ? rendered : staticTitle;
                }
              : () => staticTitle
            : undefined;
    const entry: PluginRuntimeToolEntry = {
      registrationId,
      connectionId: input.connectionId,
      pluginId,
      sessionId: input.sessionId,
      name,
      exposedName: name,
      description: input.description,
      parameters: normalizeParameters(input.parameters),
      disclosure: input.disclosure ?? 'deferred',
      hasPresent: input.hasPresent === true || typeof input.present === 'function',
      hasTitle: input.hasTitle === true || titleFn !== undefined,
      ...(staticTitle !== undefined ? { staticTitle } : {}),
      ...(titleTemplate !== undefined ? { titleTemplate } : {}),
      ...(titleFn !== undefined ? { title: titleFn } : {}),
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
    const byPluginAndName = new Map<string, PluginRuntimeToolEntry>();
    for (const entry of this.entries.values()) {
      if (entry.sessionId === undefined) {
        byPluginAndName.set(`${entry.pluginId}\0${entry.name}`, entry);
      }
    }
    for (const entry of this.entries.values()) {
      if (entry.sessionId === sessionId) {
        byPluginAndName.set(`${entry.pluginId}\0${entry.name}`, entry);
      }
    }

    const nameCounts = new Map<string, number>();
    for (const entry of byPluginAndName.values()) {
      nameCounts.set(entry.name, (nameCounts.get(entry.name) ?? 0) + 1);
    }

    const resolved: PluginRuntimeToolEntry[] = [];
    for (const entry of byPluginAndName.values()) {
      const collides = (nameCounts.get(entry.name) ?? 0) > 1;
      const exposedName = collides
        ? disambiguatedPluginToolName(entry.pluginId, entry.name)
        : entry.name;
      resolved.push(
        exposedName === entry.exposedName ? entry : { ...entry, exposedName },
      );
    }
    return resolved.toSorted((a, b) => a.exposedName.localeCompare(b.exposedName));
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
        output: `Plugin tool "${entry.exposedName}" cannot run because "ui_plugins" is disabled.`,
        isError: true,
      };
    }
    const current = this.entries.get(entry.registrationId);
    if (current === undefined) {
      return {
        output: `Plugin tool "${entry.exposedName}" is no longer registered.`,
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
    const allowed = await this.governance.hasActiveScope(
      entry.pluginId,
      pluginInfo.manifest?.ui,
      'tools:register',
    );
    if (!allowed) {
      const isDeclared = (pluginInfo.manifest?.ui?.permissions?.scopes ?? []).includes(
        'tools:register',
      );
      const diagKind = isDeclared ? 'permission-unapproved' : 'permission-undeclared';
      const diagMsg = isDeclared
        ? 'tools.execute: Scope "tools:register" is declared in kimi.plugin.json but not yet approved by the user in plugin settings'
        : 'tools.execute: Scope "tools:register" is missing from kimi.plugin.json permissions.scopes';
      const msg = `Plugin "${entry.pluginId}" does not have active "tools:register" permission.`;
      await this.governance
        .appendDiagnostic(entry.pluginId, { kind: diagKind, message: diagMsg })
        .catch(() => undefined);
      return {
        output: msg,
        isError: true,
      };
    }

    const timeoutController = new AbortController();
    const timer = setTimeout(() => {
      timeoutController.abort(
        new Error(`Plugin tool "${entry.exposedName}" timed out after ${entry.timeoutMs}ms`),
      );
    }, entry.timeoutMs);
    timer.unref?.();

    const combinedSignal = AbortSignal.any([signal, timeoutController.signal]);
    try {
      return await abortable(
        entry.execute({ ...request, toolName: entry.name }, combinedSignal),
        combinedSignal,
      );
    } catch (error) {
      if (signal.aborted) throw error;
      const errMsg = error instanceof Error ? error.message : String(error);
      await this.governance
        .appendDiagnostic(entry.pluginId, {
          kind: timeoutController.signal.aborted ? 'timeout' : 'runtime-error',
          message: `Tool "${entry.exposedName}" execution failed: ${errMsg}`,
        })
        .catch(() => undefined);
      return {
        output: errMsg,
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

  private findSamePluginOverlappingEntries(
    pluginId: string,
    name: string,
    sessionId: string | undefined,
  ): PluginRuntimeToolEntry[] {
    const out: PluginRuntimeToolEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.pluginId !== pluginId || entry.name !== name) continue;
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
    if (this.entries.size > 0) {
      this.entries.clear();
      this.onDidChangeEmitter.fire({});
    }
  }

  private async pruneInactivePlugins(): Promise<void> {
    if (this.entries.size === 0) return;
    const pluginIds = new Set([...this.entries.values()].map((e) => e.pluginId));
    for (const pluginId of pluginIds) {
      let keep = false;
      try {
        const info = await this.plugins.getPluginInfo({ id: pluginId });
        if (info.enabled && info.state === 'ok') {
          keep = await this.governance.hasActiveScope(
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
    @ref(ISessionPluginModeService)
    private readonly sessionPluginModesRef?: LiveRef<ISessionPluginModeService>,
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
    if (this.sessionPluginModesRef !== undefined) {
      const attach = (): void => {
        const svc = this.sessionPluginModesRef?.current;
        if (svc !== undefined) {
          this._register(
            svc.onDidChange(() => {
              this.sync();
            }),
          );
        }
      };
      attach();
      this._register(
        this.sessionPluginModesRef.onDidChange(() => {
          attach();
          this.sync();
        }),
      );
    }
    this._register(
      this.loop.beforeStart('plugin.runtime-tools', async () => {
        await this.sessionPluginModesRef?.current?.ensurePluginsLoaded();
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
    const modeService = this.sessionPluginModesRef?.current;
    const desired = this.runtimeTools
      .listForSession(this.sessionContext.sessionId)
      .filter(
        (entry) =>
          modeService === undefined ||
          modeService.isRuntimeToolAllowed(
            entry.pluginId,
            entry.name,
            entry.exposedName,
          ),
      );
    const desiredByExposedName = new Map(desired.map((entry) => [entry.exposedName, entry]));

    for (const [exposedName, current] of this.mounted) {
      const target = desiredByExposedName.get(exposedName);
      if (target === undefined || target.registrationId !== current.registrationId) {
        current.disposable.dispose();
        this.mounted.delete(exposedName);
        this.loop.removeActiveTool(exposedName);
      }
    }

    for (const entry of desired) {
      if (this.mounted.has(entry.exposedName)) {
        this.loop.addActiveTool(entry.exposedName);
        continue;
      }
      if (
        this.registry.resolve(entry.exposedName) !== undefined ||
        this.registry.isReserved(entry.exposedName)
      ) {
        continue;
      }
      const executable = this.createExecutableTool(entry);
      const disposable = this.registry.register(executable, {
        source: 'user',
        disclosure: entry.disclosure,
      });
      this.mounted.set(entry.exposedName, {
        registrationId: entry.registrationId,
        disposable,
      });
      this.loop.addActiveTool(entry.exposedName);
    }
  }

  private createExecutableTool(entry: PluginRuntimeToolEntry): AgentCoreTool {
    return {
      name: entry.exposedName,
      description: entry.description,
      parameters: entry.parameters,
      prepare: (ctx) => {
        const args = isPlainRecord(ctx.args) ? ctx.args : {};
        const customTitle = entry.title?.(args);
        const presentation = entry.present?.(args);
        const label =
          (typeof customTitle === 'string' && customTitle.trim().length > 0
            ? customTitle.trim()
            : undefined) ?? presentation?.label;
        const summary = presentation?.summary ?? label ?? `${entry.pluginId}:${entry.name}`;
        const display: ToolInputDisplay = {
          kind: 'generic',
          summary,
          detail: args,
        };
        return {
          type: 'execute',
          prepared: {
            approvalRule: entry.exposedName,
            description: label ?? `Run plugin tool ${entry.exposedName}`,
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
            `Plugin tool "${entry.exposedName}" returned an error.`,
          );
        }
        ctx.set({ isError: false });
        return contentToolReturn(result.output);
      },
    };
  }
}
