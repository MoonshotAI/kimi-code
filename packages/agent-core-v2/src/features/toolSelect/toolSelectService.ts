import { Service } from '#/_base/di/service';
import { abortable } from '#/_base/utils/abort';
import {
  TOOL_LIFECYCLE_PART_KIND,
  createSystemMessage,
  readToolLifecycleMeta,
  type ContentPart,
  type Message,
  type ToolDescription as Tool,
} from '@moonshot-ai/core/llm/message';
import { AgentSpaceImpl } from '#/agent/agentContext/agentSpace';
import type { PromptOrigin } from '#/agent/contextMemory/types';
import { CompactionCompleted } from '#/features/compaction/compactionOps';
import { ContextUndone } from '#/agent/undo/undoService';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { systemReminderContent, wrapSystemReminder } from '#/features/reminder/systemReminder';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { isMcpToolName, type ToolInfo } from '#/tool/toolContract';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { failedToolReturn } from '#/agent/toolExecutor/toolPrepared';
import { rejectToolCall } from '#/agent/toolExecutor/toolResult';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { IEventBus } from '#/app/event/eventBus';
import { IConfigService } from '#/app/config/config';
import { DEFAULT_MCP_STARTUP_WAIT_MS, MCP_SECTION, type McpSection } from '#/features/mcp/app/mcpConfig/configSection';
import { ISessionMcpHandle } from '#/features/mcp/session/sessionMcpHandle';
import { mcpToolRemovedMessage } from '#/features/mcp/agent/tools/mcp';
import { sanitizeMcpNamePart } from '#/mcpCore/tool-naming';
import { timeoutOutcome } from '#/_base/utils/promise';

import {
  collectCurrentDynamicTools,
  collectLoadedDynamicTools,
  collectPendingSchemaUpdateNames,
  DYNAMIC_TOOL_SCHEMA_VARIANT,
  foldAnnouncedToolNames,
  isDynamicToolSchemaMessage,
  isLoadableToolsAnnouncement,
  isLoadableToolsSnapshotAnnouncement,
  LOADABLE_TOOLS_VARIANT,
  renderLoadableToolsAnnouncement,
  shapeUnsupportedDynamicToolContext,
} from './dynamicTools';
import { findPostCompactionBoundary } from '#/features/compaction/compactionBoundary';
import {
  IAgentToolSelectService,
  SELECT_TOOLS_TOOL_NAME,
  type LoadToolsResult,
  type ShapedToolEntry,
  type ToolSelectAnnouncement,
  type ToolSelectAnnouncementDisclosure,
  type ToolSelectCapabilities,
} from './toolSelect';
import {
  ToolSelectInitialized,
  ToolSelectToolsChanged,
  toolSelectKey,
  toolSelectParametersSignature,
  toolSelectSchemaSignature,
  type ToolSelectChange,
  type ToolSelectModelState,
  type ToolSelectTool,
} from './toolSelectOps';

const STOP_RETRY_THRESHOLD = 2;
const EMPTY_TOOL_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {},
};

export class AgentToolSelectService extends Service implements IAgentToolSelectService {
  declare readonly _serviceBrand: undefined;

  private reconcileTail: Promise<void> = Promise.resolve();
  private readonly notifiedUpdates = new Map<string, string>();
  private didFoldNotifiedUpdates = false;
  private pendingInitialization: readonly ToolSelectTool[] | undefined;
  private projectedAnnouncements: readonly Message[] = [];
  private projectedHistoryRevision = -1;

  constructor(
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IAgentLoopService private readonly profile: IAgentLoopService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
    @IAgentStateService private readonly states: IAgentStateService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IEventBus private readonly eventBus: IEventBus,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentReminderService private readonly reminder: IAgentReminderService,
    @ISessionMcpHandle private readonly mcpHandle: ISessionMcpHandle,
    @IConfigService private readonly configService: IConfigService,
  ) {
    super();
    this.states.contributeState(toolSelectKey);
    this._register(
      this.eventBus.subscribe(CompactionCompleted, () => this.foldNotifiedUpdates()),
    );
    this._register(
      this.eventBus.subscribe(ContextUndone, () => this.foldNotifiedUpdates()),
    );
    this._register(toolExecutor.registerHook({
      validating: (context) => {
        if (!this.enabled()) return undefined;
        if (!collectPendingSchemaUpdateNames(this.history(), this.currentTools()).has(context.call.name)) {
          return undefined;
        }
        const text = schemaUpdateReloadToolOutput(context.call.name);
        return {
          reject: text,
          result: failedToolReturn(text),
        };
      },
      starting: (context) => {
        const text = this.describeUnavailableTool(context.call.name);
        return text === undefined
          ? undefined
          : rejectToolCall(context, { output: text, isError: true });
      },
    }));
  }

  private history(): readonly Message[] {
    const space = this.scopeContext.agentContext.space;
    const raw = space instanceof AgentSpaceImpl ? space.readHistory() : [];
    return this.withPreservedDynamicSchemas(raw);
  }

  enabled(capabilities: ToolSelectCapabilities | undefined = this.profile.getModelCapabilities()): boolean {
    return capabilities?.dynamically_loaded_tools === true && capabilities.tool_use === true;
  }

  async prepareForRequest(signal?: AbortSignal): Promise<void> {
    await this.reconcileForRequest(signal, true);
  }

  async prepareCatalog(signal?: AbortSignal): Promise<void> {
    await this.reconcileForRequest(signal, false);
  }

  private async reconcileForRequest(signal: AbortSignal | undefined, publishInitialization: boolean): Promise<void> {
    const work = this.reconcileTail.then(async () => {
      await this.awaitInitialMcp(signal);
      if (publishInitialization) await this.publishDeferredInitialization();
      await this.reconcile(signal, publishInitialization);
    });
    this.reconcileTail = work.catch(() => {});
    await (signal === undefined ? work : abortable(work, signal));
  }

  private async awaitInitialMcp(signal?: AbortSignal): Promise<void> {
    const waitMs =
      this.configService.get<McpSection | undefined>(MCP_SECTION)?.startupWaitMs ?? DEFAULT_MCP_STARTUP_WAIT_MS;
    const remainingMs = waitMs - this.mcpHandle.connectionManager.initialLoadDurationMs();
    if (remainingMs <= 0) return;
    const deadline = timeoutOutcome(remainingMs, undefined);
    try {
      const settled = Promise.race([this.mcpHandle.ready, deadline]);
      await (signal === undefined ? settled : abortable(settled, signal));
    } finally {
      deadline.clear();
    }
  }

  defaultTools(disclosure = this.enabled()): readonly Tool[] {
    return this.defaultToolsForDisclosure(disclosure);
  }

  requestTools(
    base: readonly Tool[] | undefined,
    disclosure = this.enabled(),
  ): readonly Tool[] {
    // Non-negotiable product decision: top-level tools come only from shaping the frozen loop
    // baseline, never from the live registry. Tools outside the baseline (late-connected MCP
    // servers or mid-session list_changed additions) are announced in reminders only: models
    // with dynamically_loaded_tools load them via select_tools; other models cannot call them
    // in this session. Appending them would invalidate the provider prompt cache prefix.
    const tools = base ?? [];
    let shaped: Tool[] | undefined;
    for (let index = 0; index < tools.length; index += 1) {
      const tool = tools[index]!;
      const drop = disclosure
        ? tool.deferred === true
        : tool.name === SELECT_TOOLS_TOOL_NAME;
      if (drop) {
        if (shaped === undefined) shaped = tools.slice(0, index);
        continue;
      }
      if (!disclosure && tool.deferred === true) {
        if (shaped === undefined) shaped = tools.slice(0, index);
        const { deferred: _deferred, ...description } = tool;
        shaped.push(description);
        continue;
      }
      shaped?.push(tool);
    }
    return shaped ?? tools;
  }

  shapeTools(
    entries: readonly ToolInfo[],
    disclosure = this.enabled(),
  ): readonly ShapedToolEntry[] {
    return this.shapeToolsForDisclosure(entries, disclosure);
  }

  shapeHistory(
    messages: readonly Message[],
    disclosure = this.enabled(),
    tools = this.defaultTools(disclosure),
    deferred?: readonly Tool[],
  ): readonly Message[] {
    const shaped = this.shapeHistoryForDisclosure(messages, disclosure, tools, deferred);
    if (deferred !== undefined) {
      this.projectedAnnouncements = shaped.filter(isLoadableToolsAnnouncement);
      this.projectedHistoryRevision = this.profile.historyRevision();
    }
    return shaped;
  }

  load(names: readonly string[]): LoadToolsResult {
    const current = this.currentTools();
    const loadable = new Set(this.loadableToolNames());
    const loaded = collectCurrentDynamicTools(this.history(), current);
    const historicallyLoaded = this.historicallyLoadedToolNames();
    this.resetFailuresIfToolsChanged(current);
    const toLoad: string[] = [];
    const alreadyAvailable: string[] = [];
    const alreadyCallable: string[] = [];
    const staleLoaded: string[] = [];
    const policyDenied: string[] = [];
    const unknown: string[] = [];
    for (const name of new Set(names)) {
      const info = current.find((entry) => entry.name === name);
      if (
        this.toolPolicy.isToolDenied(name, info?.source) ||
        (info !== undefined && !this.isToolActiveForSelection(info))
      ) {
        policyDenied.push(name);
      } else if (loadable.has(name)) {
        if (loaded.has(name)) alreadyAvailable.push(name);
        else toLoad.push(name);
      } else if (this.isStaticCallable(name, current)) {
        alreadyCallable.push(name);
      } else if (historicallyLoaded.has(name)) {
        staleLoaded.push(name);
      } else {
        unknown.push(name);
      }
    }
    const escalated: Record<string, number> = {};
    const succeeded = toLoad.length > 0 || alreadyAvailable.length > 0 || alreadyCallable.length > 0;
    this.consecutiveFailures = succeeded ? 0 : this.consecutiveFailures + 1;
    for (const name of [...toLoad, ...alreadyAvailable, ...alreadyCallable]) {
      this.failedSelectionAttempts.delete(name.toLowerCase());
    }
    const attemptsByKey = new Map<string, number>();
    for (const name of [...staleLoaded, ...policyDenied, ...unknown]) {
      const key = name.toLowerCase();
      let attempts = attemptsByKey.get(key);
      if (attempts === undefined) {
        attempts = (this.failedSelectionAttempts.get(key) ?? 0) + 1;
        this.failedSelectionAttempts.set(key, attempts);
        attemptsByKey.set(key, attempts);
      }
      if (attempts >= STOP_RETRY_THRESHOLD) escalated[name] = attempts;
    }
    const suggestions: Record<string, readonly string[]> = {};
    const suggestionPool = [...loadable];
    for (const name of unknown) {
      const candidates = suggestToolNames(name, suggestionPool);
      if (candidates.length > 0) suggestions[name] = candidates;
    }
    return {
      toLoad,
      alreadyAvailable,
      alreadyCallable,
      staleLoaded,
      policyDenied,
      unknown,
      escalated,
      consecutiveFailures: this.consecutiveFailures,
      suggestions,
      loadable: [...loadable].filter((name) => !loaded.has(name)),
      schemas: toLoad
        .flatMap((name) => {
          const schema = this.schemaOf(name);
          return schema === undefined ? [] : [schema];
        })
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    };
  }

  loadableToolsAnnouncement(
    lastDisclosure?: ToolSelectAnnouncementDisclosure,
    includeSnapshot = true,
  ): ToolSelectAnnouncement | undefined {
    const state = this.modelState();
    if (state.initial === undefined) return undefined;
    this.resetFailuresIfToolsChanged(state.current);
    const revision = state.changes.length;
    let lastRevision = lastDisclosure?.revision;
    if (!includeSnapshot && (lastRevision === undefined || lastRevision > revision)) lastRevision = 0;
    if (lastRevision === undefined || lastRevision > revision) {
      const legacy = this.legacyAnnouncement(revision, !includeSnapshot);
      if (!includeSnapshot) return legacy?.disclosure.kind === 'snapshot' ? undefined : legacy;
      if (legacy !== undefined) return legacy;
      const tools = state.current.filter(
        (info) => this.isDynamicallyLoadable(info) && this.toolPolicy.isToolActive(info.name, info.source),
      );
      return {
        content: renderSnapshotAnnouncement(tools),
        disclosure: { kind: 'snapshot', revision, tools },
      };
    }
    const change = mergeToolChanges(state.changes.slice(lastRevision));
    const added = change.added.filter((tool) => this.isDynamicallyLoadable(tool));
    const removed = change.removed.filter((tool) =>
      this.isDynamicallyLoadable(tool) || !change.added.some(
        (next) => next.name === tool.name && !this.isDynamicallyLoadable(next),
      ));
    if (added.length > 0 || removed.length > 0) {
      return {
        content: renderDeltaAnnouncement(
          added,
          removed,
          state.current.some((tool) => this.isDynamicallyLoadable(tool)),
        ),
        disclosure: { kind: 'delta', revision, added, removed },
      };
    }
    const legacy = this.legacyAnnouncement(revision, !includeSnapshot);
    return !includeSnapshot && legacy?.disclosure.kind === 'snapshot' ? undefined : legacy;
  }

  private legacyAnnouncement(revision: number, excludeBaseline = false): ToolSelectAnnouncement | undefined {
    const state = this.modelState();
    const history = excludeBaseline && this.projectedHistoryRevision === this.profile.historyRevision()
      ? this.projectedAnnouncements
      : this.history();
    const announced = foldAnnouncedToolNames(history);
    const baselineNames = new Set(
      (excludeBaseline ? this.profile.baselineTools() : []).map((tool) => tool.name),
    );
    const loadable = state.current.filter(
      (info) => this.isDynamicallyLoadable(info) && this.toolPolicy.isToolActive(info.name, info.source),
    );
    const loadableNames = new Set(loadable.map((tool) => tool.name));
    const added = loadable.filter((tool) => !announced.has(tool.name) && !baselineNames.has(tool.name));
    const known = [
      ...state.current,
      ...(state.initial ?? []),
      ...state.changes.flatMap((change) => [...change.added, ...change.removed]),
    ];
    const removed = [...announced]
      .filter((name) => !loadableNames.has(name))
      .toSorted((a, b) => a.localeCompare(b))
      .flatMap((name) => {
        const tool = known.find((entry) => entry.name === name);
        return tool === undefined ? [] : [tool];
      });
    if (added.length > 0 || removed.length > 0) {
      return {
        content: renderDeltaAnnouncement(added, removed, loadable.length > 0),
        disclosure: { kind: 'delta', revision, added, removed },
      };
    }
    if (loadable.length > 0) return undefined;
    const last = history.findLast(isLoadableToolsAnnouncement);
    const text = last?.content.map((part) => part.type === 'text' ? part.text : '').join('') ?? '';
    if (text.includes('No tools are currently available for dynamic loading in this session.')) {
      return undefined;
    }
    return {
      content: renderSnapshotAnnouncement([]),
      disclosure: { kind: 'snapshot', revision, tools: [] },
    };
  }

  private modelState(): ToolSelectModelState {
    return this.states.get(toolSelectKey);
  }

  private currentTools(): readonly ToolSelectTool[] {
    const state = this.modelState();
    if (state.initial !== undefined) return state.current;
    return this.activeTools('initial');
  }

  private initialToolInfos(): readonly ToolSelectTool[] {
    return this.modelState().initial ?? this.activeTools('initial');
  }

  private activeTools(origin: ToolSelectTool['origin']): readonly ToolSelectTool[] {
    return this.toolRegistry.list()
      .filter((info) => this.toolPolicy.isToolSupported(info.name, info.source))
      .map((info) => normalizeTool(info, origin))
      .toSorted((left, right) => left.name.localeCompare(right.name));
  }

  private liveTools(origin: ToolSelectTool['origin']): readonly ToolSelectTool[] {
    const live = this.toolRegistry.list();
    return live
      .map((info) => normalizeTool(info, origin))
      .toSorted((left, right) => left.name.localeCompare(right.name));
  }

  private async publishDeferredInitialization(): Promise<void> {
    const tools = this.pendingInitialization;
    if (tools === undefined) return;
    this.pendingInitialization = undefined;
    await this.dispatcher.dispatch(
      new ToolSelectInitialized({ agentId: this.scopeContext.agentId, tools }),
    );
  }

  private async reconcile(signal: AbortSignal | undefined, publishInitialization: boolean): Promise<void> {
    signal?.throwIfAborted();
    const state = this.modelState();
    const live = this.liveTools('initial');
    if (state.initial === undefined) {
      const tools = this.activeTools('initial');
      if (publishInitialization) {
        await this.dispatcher.dispatch(
          new ToolSelectInitialized({ agentId: this.scopeContext.agentId, tools }),
        );
      } else {
        this.pendingInitialization = tools;
        this.states.set(toolSelectKey, {
          initial: tools.map((tool) => ({ ...tool })),
          current: tools.map((tool) => ({ ...tool })),
          changes: [],
        });
      }
      this.notifyUpdatedTools(live, signal);
      return;
    }
    const current = state.current;
    const currentByName = new Map(current.map((tool) => [tool.name, tool]));
    const active = this.activeTools('initial');
    const activeNames = new Set(active.map((tool) => tool.name));
    const replaced = active.flatMap((tool) => {
      const previous = currentByName.get(tool.name);
      if (previous === undefined) return [];
      if (
        previous.source === tool.source &&
        toolSelectParametersSignature(previous) === toolSelectParametersSignature(tool)
      ) return [];
      const next = { ...tool, origin: previous.origin };
      if (!this.isDynamicallyLoadable(previous) || !this.isDynamicallyLoadable(next)) return [];
      return [{ removed: previous, added: next }];
    });
    const pendingMcpPrefixes = this.mcpHandle.connectionManager.list()
      .filter((entry) => entry.status === 'pending')
      .map((entry) => `mcp__${sanitizeMcpNamePart(entry.name)}__`);
    const removed = [
      ...current.filter((tool) =>
        !activeNames.has(tool.name) &&
        !(this.toolPolicy.isToolRetired(tool.name, tool.source) && this.toolPolicy.isToolActive(tool.name, tool.source)) &&
        !(tool.source === 'mcp' && pendingMcpPrefixes.some((prefix) => tool.name.startsWith(prefix)))),
      ...replaced.map((change) => change.removed),
    ];
    const added = [
      ...active.flatMap((tool) =>
        currentByName.has(tool.name) ? [] : [{ ...tool, origin: 'runtime' as const }]),
      ...replaced.map((change) => change.added),
    ];
    if (added.length > 0 || removed.length > 0) {
      signal?.throwIfAborted();
      await this.dispatcher.dispatch(
        new ToolSelectToolsChanged({
          agentId: this.scopeContext.agentId,
          added,
          removed,
        }),
      );
    }
    this.notifyUpdatedTools(live, signal);
  }

  private foldNotifiedUpdates(): void {
    const messages = this.profile.messages();
    const { summaryIndex } = findPostCompactionBoundary(messages);
    this.notifiedUpdates.clear();
    for (let i = summaryIndex + 1; i < messages.length; i += 1) {
      const message = messages[i]!;
      const origin = message.attributes?.origin as PromptOrigin | undefined;
      if (origin?.kind !== 'injection' || origin.variant !== 'tool_update_pending') continue;
      const disclosure = readToolUpdatePendingDisclosure(origin.disclosure);
      if (disclosure === undefined) continue;
      const content = systemReminderContent(message)?.trim();
      if (content === undefined) continue;
      for (const signature of disclosure.signatures) {
        this.notifiedUpdates.set(signature, content);
      }
    }
  }

  private notifyUpdatedTools(live: readonly ToolSelectTool[], signal?: AbortSignal): void {
    if (!this.didFoldNotifiedUpdates) {
      this.didFoldNotifiedUpdates = true;
      this.foldNotifiedUpdates();
    }
    const liveByName = new Map(live.map((tool) => [tool.name, tool]));
    const pending: Array<{ readonly name: string; readonly signature: string }> = [];
    for (const active of this.modelState().current) {
      const next = liveByName.get(active.name);
      if (next === undefined) continue;
      const parametersSignature = toolSelectParametersSignature(next);
      if (parametersSignature === toolSelectParametersSignature(active)) continue;
      if (!this.toolPolicy.isToolActive(active.name, active.source)) continue;
      const signature = JSON.stringify([active.name, parametersSignature]);
      if (this.notifiedUpdates.has(signature)) continue;
      pending.push({ name: active.name, signature });
    }
    if (pending.length === 0) return;
    signal?.throwIfAborted();
    const signatures = pending.map((update) => update.signature);
    const content = toolUpdatePendingReminder(pending.map((update) => update.name));
    for (const signature of signatures) {
      this.notifiedUpdates.set(signature, content);
    }
    this.reminder.notify(content, {
      variant: 'tool_update_pending',
      disclosure: { signatures },
    });
  }

  private defaultToolsForDisclosure(disclosure: boolean): readonly Tool[] {
    const entries = this.capableTools(disclosure);
    return this.shapeToolsForDisclosure(entries, disclosure).map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters ?? EMPTY_TOOL_PARAMETERS,
      deferred: tool.deferred,
    }));
  }

  private capableTools(includeRuntime: boolean): readonly ToolSelectTool[] {
    const initial = this.initialToolInfos();
    const initialNames = new Set(initial.map((tool) => tool.name));
    const current = this.currentTools();
    const currentByName = new Map(current.map((tool) => [tool.name, tool]));
    return [
      ...initial.map((tool) => currentByName.get(tool.name) ?? tool),
      ...current.filter((tool) => includeRuntime && tool.origin === 'runtime' && !initialNames.has(tool.name)),
    ].toSorted((left, right) => left.name.localeCompare(right.name));
  }

  private shapeToolsForDisclosure(
    entries: readonly (ToolInfo | ToolSelectTool)[],
    disclosure: boolean,
  ): readonly ShapedToolEntry[] {
    const activeEntries = this.activeEntries(entries, disclosure);
    if (!disclosure) return activeEntries;
    const loaded = collectCurrentDynamicTools(this.history(), this.currentTools());
    const shaped: ShapedToolEntry[] = [];
    for (const entry of activeEntries) {
      if (entry.name === SELECT_TOOLS_TOOL_NAME) {
        shaped.push(entry);
        continue;
      }
      if (!this.isDynamicallyLoadable(entry)) {
        shaped.push(entry);
        continue;
      }
      if (!loaded.has(entry.name)) continue;
      shaped.push({ ...entry, deferred: true });
    }
    return shaped;
  }

  private shapeHistoryForDisclosure(
    messages: readonly Message[],
    disclosure: boolean,
    tools: readonly Tool[],
    deferred?: readonly Tool[],
  ): readonly Message[] {
    if (!disclosure) {
      return shapeUnsupportedDynamicToolContext(messages, new Set(tools.map((tool) => tool.name)));
    }
    const shaped = this.shapeActiveHistory(messages, tools);
    if (deferred === undefined) return shaped;
    const deferredNames = new Set(deferred.map((tool) => tool.name));
    const initialTools = this.initialToolInfos().filter((info) => deferredNames.has(info.name));
    const withoutSnapshot = shaped.filter((message) => !isLoadableToolsSnapshotAnnouncement(message));
    if (initialTools.length === 0) return withoutSnapshot;
    const snapshot: ToolSelectAnnouncementDisclosure = { kind: 'snapshot', revision: 0, tools: initialTools };
    return [
      {
        role: 'user',
        content: renderSnapshotAnnouncement(initialTools),
        attributes: {
          origin: { kind: 'injection', variant: LOADABLE_TOOLS_VARIANT, disclosure: snapshot } as PromptOrigin,
        },
      },
      ...withoutSnapshot,
    ];
  }

  private readonly failedSelectionAttempts = new Map<string, number>();

  private consecutiveFailures = 0;
  private selectionEnvironment: string | undefined;

  private resetFailuresIfToolsChanged(registryInfos: readonly ToolSelectTool[]): void {
    const environment = JSON.stringify([
      this.toolPolicy.getPolicyFingerprint(),
      registryInfos
        .map((info) => [
          info.name,
          info.description,
          info.parameters,
          info.source,
          info.disclosure,
          info.origin,
        ] as const)
        .toSorted((left, right) => left[0].localeCompare(right[0])),
    ]);
    if (environment === this.selectionEnvironment) return;
    this.selectionEnvironment = environment;
    this.consecutiveFailures = 0;
    this.failedSelectionAttempts.clear();
  }

  private historicallyLoadedToolNames(): Set<string> {
    const names = new Set<string>();
    for (const message of this.history()) {
      if (!isDynamicToolSchemaMessage(message)) continue;
      for (const tool of message.tools ?? []) names.add(tool.name);
    }
    return names;
  }

  private loadableToolNames(): string[] {
    return this.currentTools()
      .filter(
        (info) =>
          this.isDynamicallyLoadable(info) &&
          this.toolPolicy.isToolActive(info.name, info.source),
      )
      .map((info) => info.name)
      .toSorted((a, b) => a.localeCompare(b));
  }

  private isInactiveLoadedTool(name: string): boolean {
    return this.historicallyLoadedToolNames().has(name) && !this.isLoadedToolActive(name);
  }

  private isLoadedToolActive(name: string): boolean {
    const info = this.currentTools().find((entry) => entry.name === name);
    if (info === undefined) {
      return isMcpToolName(name) && this.toolPolicy.isToolActive(name, 'mcp');
    }
    if (!this.enabled()) return this.toolPolicy.isToolActive(name, info.source);
    return (
      this.toolPolicy.isToolActive(name, info.source) &&
      !collectPendingSchemaUpdateNames(this.history(), this.currentTools()).has(name) &&
      (!this.isDynamicallyLoadable(info) ||
        collectCurrentDynamicTools(this.history(), this.currentTools()).has(name))
    );
  }

  private isDynamicallyLoadable(info: ToolInfo | ToolSelectTool): boolean {
    return info.disclosure === 'deferred' ||
      ('origin' in info && info.origin === 'runtime' &&
        !this.initialToolInfos().some(
          (tool) => tool.name === info.name && tool.disclosure !== 'deferred',
        ));
  }

  private isStaticCallable(name: string, registryInfos: readonly ToolSelectTool[]): boolean {
    const info = registryInfos.find((entry) => entry.name === name);
    if (info === undefined) return false;
    return !this.isDynamicallyLoadable(info) && this.isToolActiveForSelection(info);
  }

  private isToolActiveForSelection(info: ToolInfo | ToolSelectTool): boolean {
    return info.name === SELECT_TOOLS_TOOL_NAME
      ? this.toolPolicy.isToolActiveForDisclosure(info.name, info.source)
      : this.toolPolicy.isToolActive(info.name, info.source);
  }

  private shapeActiveHistory(
    inputMessages: readonly Message[],
    tools: readonly Tool[],
  ): readonly Message[] {
    const messages = this.withPreservedDynamicSchemas(inputMessages);
    const inlineNames = new Set(tools.filter((tool) => tool.deferred !== true).map((tool) => tool.name));
    const declaredDynamicTools = new Set<string>();
    let shaped: Message[] | undefined;
    for (let i = 0; i < messages.length; i += 1) {
      const message = messages[i]!;
      const announced = isLoadableToolsAnnouncement(message)
        ? this.shapeLifecycleAnnouncement(message, declaredDynamicTools)
        : message;
      const next = this.shapeActiveMessage(announced, inlineNames, declaredDynamicTools);
      if (next === message) {
        if (shaped !== undefined) shaped.push(message);
        continue;
      }
      if (shaped === undefined) shaped = messages.slice(0, i);
      if (next !== undefined) shaped.push(next);
    }
    return shaped ?? messages;
  }

  hasUnloadedDynamicToolCall(history: readonly Message[], stepIndex: number): boolean {
    if (!this.enabled() || stepIndex < 0) return false;
    const step = history[stepIndex];
    if (step?.role !== 'assistant' || step.toolCalls.length === 0) return false;
    const current = this.currentTools();
    const prefix = history.slice(0, stepIndex);
    const loaded = collectCurrentDynamicTools(prefix, current);
    const pendingUpdates = collectPendingSchemaUpdateNames(prefix, current);
    return step.toolCalls.some((call) => {
      if (call.name === SELECT_TOOLS_TOOL_NAME) return false;
      const info = current.find((entry) => entry.name === call.name);
      if (info === undefined || !this.isDynamicallyLoadable(info)) return false;
      return !loaded.has(call.name) || pendingUpdates.has(call.name);
    });
  }

  private withPreservedDynamicSchemas(
    messages: readonly Message[],
  ): readonly Message[] {
    const { preservedAssistantIndex } = findPostCompactionBoundary(messages);
    if (preservedAssistantIndex < 0) return messages;
    const preserved = messages[preservedAssistantIndex];
    if (preserved?.role !== 'assistant' || preserved.toolCalls.length === 0) return messages;

    const declaredBefore = new Set(
      collectLoadedDynamicTools(messages.slice(0, preservedAssistantIndex)).keys(),
    );
    const carried: Tool[] = [];
    for (const call of preserved.toolCalls) {
      if (call.name === SELECT_TOOLS_TOOL_NAME || declaredBefore.has(call.name)) continue;
      const schema = this.dynamicSchemaForPreservedCall(call.name);
      if (schema === undefined) continue;
      declaredBefore.add(call.name);
      carried.push(schema);
    }
    if (carried.length === 0) return messages;
    const origin = { kind: 'injection' as const, variant: DYNAMIC_TOOL_SCHEMA_VARIANT };
    const declaration = createSystemMessage([], { origin }, carried);
    return [
      ...messages.slice(0, preservedAssistantIndex),
      declaration,
      ...messages.slice(preservedAssistantIndex),
    ];
  }

  private dynamicSchemaForPreservedCall(name: string): Tool | undefined {
    const snapshot = this.modelState().atCompaction ?? this.initialToolInfos();
    const tool = snapshot.find((entry) => entry.name === name);
    if (tool === undefined || !this.isDynamicallyLoadable(tool)) return undefined;
    return {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    };
  }

  private shapeLifecycleAnnouncement(
    message: Message,
    declaredDynamicTools: Set<string>,
  ): Message {
    let content: ContentPart[] | undefined;
    for (let i = 0; i < message.content.length; i += 1) {
      const part = message.content[i]!;
      if (part.type !== 'text') {
        content?.push(part);
        continue;
      }
      const lifecycle = readToolLifecycleMeta(part);
      if (lifecycle === undefined) {
        content?.push(part);
        continue;
      }
      const removed = lifecycle.removed.filter((name) => declaredDynamicTools.delete(name));
      const text = lifecycle.added.some((name) => lifecycle.removed.includes(name))
        ? wrapSystemReminder(renderLoadableToolsAnnouncement(lifecycle.added, lifecycle.removed))
        : part.text;
      if (removed.length === lifecycle.removed.length && text === part.text) {
        content?.push(part);
        continue;
      }
      if (content === undefined) content = message.content.slice(0, i);
      content.push({ ...part, text, meta: { ...lifecycle, removed } });
    }
    return content === undefined ? message : { ...message, content };
  }

  private shapeActiveMessage(
    message: Message,
    inlineNames: ReadonlySet<string>,
    declaredDynamicTools: Set<string>,
  ): Message | undefined {
    if (message.role !== 'system') return message;
    const tools = message.tools;
    if (tools === undefined || tools.length === 0) return message;

    let kept: Tool[] | undefined;
    for (let i = 0; i < tools.length; i += 1) {
      const tool = tools[i]!;
      if (!inlineNames.has(tool.name) && !declaredDynamicTools.has(tool.name)) {
        declaredDynamicTools.add(tool.name);
        if (kept !== undefined) kept.push(tool);
        continue;
      }
      if (kept === undefined) kept = tools.slice(0, i);
    }
    if (kept === undefined) return message;
    if (kept.length > 0) return { ...message, tools: kept };

    const { tools: _tools, ...rest } = message;
    if (rest.content.length === 0) return undefined;
    return rest;
  }

  private schemaOf(name: string): Tool | undefined {
    const tool = this.currentTools().find((entry) => entry.name === name);
    if (tool === undefined) return undefined;
    return {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    };
  }

  private activeEntries<T extends ToolInfo | ToolSelectTool>(
    entries: readonly T[],
    disclosure: boolean,
  ): readonly T[] {
    let filtered: T[] | undefined;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      const active =
        this.toolPolicy.isToolActive(entry.name, entry.source) ||
        (disclosure &&
          entry.name === SELECT_TOOLS_TOOL_NAME &&
          this.toolPolicy.isToolActiveForDisclosure(entry.name, entry.source));
      const keep = active && (disclosure || entry.name !== SELECT_TOOLS_TOOL_NAME);
      if (keep) {
        if (filtered !== undefined) filtered.push(entry);
        continue;
      }
      if (filtered === undefined) filtered = entries.slice(0, i);
    }
    return filtered ?? entries;
  }

  private describeUnavailableTool(name: string): string | undefined {
    if (this.enabled() && collectPendingSchemaUpdateNames(this.history(), this.currentTools()).has(name)) {
      return schemaUpdateReloadToolOutput(name);
    }
    if (!this.isInactiveLoadedTool(name)) return undefined;
    return inactiveLoadedToolOutput(name);
  }

  describeMissingTool(name: string): string | undefined {
    if (this.toolRegistry.resolve(name) !== undefined) return undefined;
    if (
      isMcpToolName(name) &&
      this.mcpHandle.connectionManager.list().some(
        (entry) => entry.status === 'removed' && name.startsWith(`mcp__${sanitizeMcpNamePart(entry.name)}__`),
      )
    ) {
      return mcpToolRemovedMessage(name);
    }
    if (!this.historicallyLoadedToolNames().has(name)) return undefined;
    if (isMcpToolName(name)) {
      return (
        `Tool "${name}" was loaded but its MCP server is currently disconnected. ` +
        'It may become available again when the server reconnects; do not retry immediately.'
      );
    }
    return (
      `Tool "${name}" was loaded but is no longer registered. ` +
      'Do not retry it unless it becomes available again.'
    );
  }
}

function normalizeTool(info: ToolInfo, origin: ToolSelectTool['origin']): ToolSelectTool {
  return {
    name: info.name,
    description: info.description,
    parameters: structuredClone(info.parameters ?? EMPTY_TOOL_PARAMETERS),
    source: info.source,
    disclosure: info.disclosure,
    origin,
  };
}

function mergeToolChanges(changes: readonly ToolSelectChange[]): ToolSelectChange {
  const first = new Map<string, ToolSelectTool | undefined>();
  const last = new Map<string, ToolSelectTool | undefined>();
  for (const change of changes) {
    for (const tool of change.removed) {
      if (!first.has(tool.name)) first.set(tool.name, tool);
      last.set(tool.name, undefined);
    }
    for (const tool of change.added) {
      if (!first.has(tool.name)) first.set(tool.name, undefined);
      last.set(tool.name, tool);
    }
  }
  const unchanged = (name: string): boolean => {
    const before = first.get(name);
    const after = last.get(name);
    return before !== undefined && after !== undefined &&
      before.source === after.source &&
      toolSelectSchemaSignature(before) === toolSelectSchemaSignature(after);
  };
  return {
    added: changes.flatMap((change) => change.added)
      .filter((tool) => last.get(tool.name) === tool && !unchanged(tool.name)),
    removed: changes.flatMap((change) => change.removed)
      .filter((tool) => first.get(tool.name) === tool && !unchanged(tool.name)),
  };
}

function renderSnapshotAnnouncement(tools: readonly ToolSelectTool[]): ContentPart[] {
  const names = tools.map((tool) => tool.name).toSorted((a, b) => a.localeCompare(b));
  return [{
    type: 'text',
    text: wrapSystemReminder(renderLoadableToolsAnnouncement(names, [], names.length > 0)),
    meta: { kind: TOOL_LIFECYCLE_PART_KIND, added: names, removed: [] },
  }];
}

function renderDeltaAnnouncement(
  added: readonly ToolSelectTool[],
  removed: readonly ToolSelectTool[],
  hasLoadable: boolean,
): ContentPart[] {
  const addedNames = added.map((tool) => tool.name);
  const removedNames = removed.map((tool) => tool.name);
  return [{
    type: 'text',
    text: wrapSystemReminder(renderLoadableToolsAnnouncement(addedNames, removedNames, hasLoadable)),
    meta: { kind: TOOL_LIFECYCLE_PART_KIND, added: addedNames, removed: removedNames },
  }];
}

function suggestToolNames(name: string, pool: readonly string[]): readonly string[] {
  const lower = name.toLowerCase();
  const caseFix = pool.filter((candidate) => candidate.toLowerCase() === lower);
  if (caseFix.length > 0) return caseFix.toSorted((a, b) => a.localeCompare(b)).slice(0, 3);
  const matches = new Set<string>();
  const stripped = lower.startsWith('mcp__') ? lower.slice('mcp__'.length) : lower;
  if (stripped.length >= 3) {
    for (const candidate of pool) {
      if (candidate.toLowerCase().includes(stripped)) matches.add(candidate);
    }
  }
  if (matches.size === 0) {
    for (const candidate of pool) {
      const segments = candidate.split('__');
      const last = segments.at(-1)!.toLowerCase();
      if (last.length >= 3 && lower.includes(last)) matches.add(candidate);
    }
  }
  return [...matches].toSorted((a, b) => a.localeCompare(b)).slice(0, 3);
}

function readToolUpdatePendingDisclosure(value: unknown): { readonly signatures: readonly string[] } | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const signatures = (value as { readonly signatures?: unknown }).signatures;
  if (!Array.isArray(signatures) || !signatures.every((entry) => typeof entry === 'string')) return undefined;
  return { signatures };
}

function toolUpdatePendingReminder(names: readonly string[]): string {
  if (names.length === 1) {
    return `Tool "${names[0]}" has an update, but the update is not applied in this session. ` +
      'Continue using the currently registered version.';
  }
  const listed = names.map((name) => `"${name}"`).join(', ');
  return `Tools ${listed} have updates, but the updates are not applied in this session. ` +
    'Continue using the currently registered versions.';
}

function schemaUpdateReloadToolOutput(name: string): string {
  return `Tool "${name}" has a schema update. Use select_tools to load the updated schema before calling it again.`;
}

function inactiveLoadedToolOutput(name: string): string {
  return (
    `Tool "${name}" was loaded but is no longer active. ` +
    'Ask the user to enable it before calling it again.'
  );
}
