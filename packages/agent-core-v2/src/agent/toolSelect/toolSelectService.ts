import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { Service } from '#/_base/di/service';
import { abortable } from '#/_base/utils/abort';
import { timeoutOutcome } from '#/_base/utils/promise';
import { ContextSpliced } from '#/agent/contextMemory/contextEvents';
import { IAgentContextMemoryService } from '#/agent/contextMemory/contextMemory';
import type { ContextMessage } from '#/agent/contextMemory/types';
import {
  CompactionCancelled,
  CompactionCompleted,
  FullCompactionBegin,
} from '#/agent/fullCompaction/compactionOps';
import { IAgentProfileService } from '#/agent/profile/profile';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IConfigService } from '#/app/config/config';
import { IEventBus } from '#/app/event/eventBus';
import { DEFAULT_MCP_STARTUP_WAIT_MS, MCP_SECTION, type McpSection } from '#/app/mcpConfig/configSection';
import { LifecycleScope } from '#/app/scopes';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { IAgentReminderService } from '#/features/reminder/reminderService';
import { systemReminderContent, wrapSystemReminder } from '#/features/reminder/systemReminder';
import { ISessionMcpHandle } from '#/session/mcp/sessionMcpHandle';
import { sanitizeMcpNamePart } from '#/mcpCore/tool-naming';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { defineState } from '#/state/state';
import { isMcpToolName, type ToolInfo } from '#/tool/toolContract';
import { readToolLifecycleMeta } from '@moonshot-ai/core/llm/message';
import type { ContentPart, ToolDescription as Tool } from '#human/llm/message';

import {
  collectLoadedDynamicTools,
  collectPendingSchemaUpdateNames,
  foldAnnouncedToolNames,
  isDynamicToolSchemaMessage,
  isLoadableToolsAnnouncement,
  isRetrievedToolsAnnouncement,
  LOADABLE_TOOLS_VARIANT,
  NO_LOADABLE_TOOLS_MESSAGE,
  renderLoadableToolsAnnouncement,
  renderRetrievedToolsAnnouncement,
  stripDynamicToolContext,
  stripStaleRetrievedToolsAnnouncements,
} from './dynamicTools';
import { rankToolsByQuery, type ToolSearchHit } from './toolRetriever';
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

export const toolSelectPendingLoadedKey = defineState<Set<string>>(
  'toolSelect.pendingLoaded',
  () => new Set(),
);

const STOP_RETRY_THRESHOLD = 2;
const RETRIEVAL_MIN_TOOLS = 20;
const RETRIEVAL_TOP_K = 10;
const EMPTY_TOOL_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {},
};

export class AgentToolSelectService extends Service implements IAgentToolSelectService {
  declare readonly _serviceBrand: undefined;

  private reconcileTail: Promise<void> = Promise.resolve();
  private readonly notifiedUpdates = new Map<string, string>();
  private readonly preCompactionLoadedTools = new Set<string>();

  constructor(
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IAgentProfileService private readonly profile: IAgentProfileService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentContextMemoryService private readonly context: IAgentContextMemoryService,
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
    @IEventBus eventBus: IEventBus,
    @IAgentStateService private readonly states: IAgentStateService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @ISessionMcpHandle private readonly mcpHandle: ISessionMcpHandle,
    @IConfigService private readonly configService: IConfigService,
    @IAgentReminderService private readonly reminder: IAgentReminderService,
  ) {
    super();
    this.states.contributeState(toolSelectKey);
    this.states.contributeState(toolSelectPendingLoadedKey);
    this._register(
      toolExecutor.registerUnavailableToolDescriber((name) => this.describeUnavailableTool(name)),
    );
    this._register(
      toolExecutor.registerMissingToolDescriber((name) => this.describeMissingTool(name)),
    );
    this._register(
      eventBus.subscribe(FullCompactionBegin, (event) => {
        if (event.agentId !== this.scopeContext.agentId) return;
        this.snapshotPreCompactionLoadedTools();
      }),
    );
    this._register(
      eventBus.subscribe(CompactionCancelled, (event) => {
        if (event.agentId !== this.scopeContext.agentId) return;
        this.preCompactionLoadedTools.clear();
      }),
    );
    this._register(
      eventBus.subscribe(CompactionCompleted, (event) => {
        if (event.agentId !== this.scopeContext.agentId) return;
        this.pendingLoaded.clear();
        this.restorePreCompactionLoadedTools();
      }),
    );
    this._register(
      eventBus.subscribe(ContextSpliced, (splice) => {
        if (splice.deleteCount === 0 || splice.messages.length > 0) return;
        this.dropPendingLoadedNotLanded();
      }),
    );
    this._register(
      eventBus.subscribe(ContextSpliced, (event) => {
        if (event.deleteCount === 0) return;
        const surviving = new Set(
          event.messages
            .filter(
              (message) =>
                message.origin?.kind === 'injection' && message.origin.variant === 'tool_update_pending',
            )
            .map((message) => systemReminderContent(message)?.trim()),
        );
        for (const [signature, text] of this.notifiedUpdates) {
          if (!surviving.has(text)) this.notifiedUpdates.delete(signature);
        }
      }),
    );
  }

  private get pendingLoaded(): Set<string> {
    return this.states.get(toolSelectPendingLoadedKey);
  }

  private dropPendingLoadedNotLanded(): void {
    if (this.pendingLoaded.size === 0) return;
    const landed = new Set(
      collectLoadedDynamicTools(this.context.get(), this.currentTools()).keys(),
    );
    for (const name of this.pendingLoaded) {
      if (!landed.has(name)) this.pendingLoaded.delete(name);
    }
  }

  private snapshotPreCompactionLoadedTools(): void {
    this.preCompactionLoadedTools.clear();
    if (!this.enabled()) return;
    const currentByName = new Map(this.currentTools().map((entry) => [entry.name, entry]));
    for (const name of this.activeLoadedToolNames()) {
      const info = currentByName.get(name);
      if (info === undefined || this.isDynamicallyLoadable(info)) {
        this.preCompactionLoadedTools.add(name);
      }
    }
  }

  private restorePreCompactionLoadedTools(): void {
    if (this.preCompactionLoadedTools.size === 0) return;
    try {
      if (!this.enabled()) return;
      const current = this.currentTools();
      const currentByName = new Map(current.map((entry) => [entry.name, entry]));
      const landed = new Set(collectLoadedDynamicTools(this.context.get(), current).keys());
      for (const name of this.preCompactionLoadedTools) {
        if (landed.has(name)) continue;
        const info = currentByName.get(name);
        const restorable =
          info === undefined
            ? isMcpToolName(name) && this.toolPolicy.isToolActive(name, 'mcp')
            : this.isDynamicallyLoadable(info) && this.toolPolicy.isToolActive(info.name, info.source);
        if (restorable) this.pendingLoaded.add(name);
      }
    } finally {
      this.preCompactionLoadedTools.clear();
    }
  }

  enabled(capabilities: ToolSelectCapabilities = this.profile.getModelCapabilities()): boolean {
    return capabilities.dynamically_loaded_tools === true && capabilities.tool_use === true;
  }

  async prepareForRequest(signal?: AbortSignal): Promise<void> {
    const work = this.reconcileTail.then(async () => {
      await this.awaitInitialMcp(signal);
      return this.reconcile(signal);
    });
    this.reconcileTail = work.catch(() => {});
    await (signal === undefined ? work : abortable(work, signal));
  }

  private async awaitInitialMcp(signal?: AbortSignal): Promise<void> {
    const waitMs =
      this.configService.get<McpSection | undefined>(MCP_SECTION)?.startupWaitMs ??
      DEFAULT_MCP_STARTUP_WAIT_MS;
    const remainingMs = waitMs - this.mcpHandle.connectionManager.initialLoadDurationMs();
    if (remainingMs <= 0) return;
    const deadline = timeoutOutcome(remainingMs, null);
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

  initialTools(): readonly Tool[] {
    return this.defaultToolsForDisclosure(this.enabled());
  }

  requestTools(
    base: readonly Tool[] | undefined,
    disclosure = this.enabled(),
  ): readonly Tool[] {
    const tools = disclosure ? (base ?? []) : this.withDefaultTools(base ?? []);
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
        void _deferred;
        shaped.push(description);
        continue;
      }
      shaped?.push(tool);
    }
    return this.withInlineRuntimeTools(shaped ?? tools);
  }

  private withDefaultTools(base: readonly Tool[]): readonly Tool[] {
    const present = new Set(base.map((tool) => tool.name));
    const restoredNames = new Set(
      this.initialSelectTools()
        .filter((tool) => tool.disclosure === 'deferred')
        .map((tool) => tool.name),
    );
    const missing = this.defaultTools(false).filter(
      (tool) => restoredNames.has(tool.name) && !present.has(tool.name),
    );
    return missing.length === 0 ? base : [...base, ...missing];
  }

  private withInlineRuntimeTools(tools: readonly Tool[]): readonly Tool[] {
    const present = new Set(tools.map((tool) => tool.name));
    let extra: Tool[] | undefined;
    for (const info of this.currentTools()) {
      if (info.disclosure !== 'inline' || present.has(info.name)) continue;
      if (!this.toolPolicy.isToolActive(info.name, info.source)) continue;
      extra ??= [];
      extra.push({
        name: info.name,
        description: info.description,
        parameters: info.parameters ?? EMPTY_TOOL_PARAMETERS,
      });
    }
    return extra === undefined ? tools : [...tools, ...extra];
  }

  shapeTools(
    entries: readonly ToolInfo[],
    disclosure = this.enabled(),
  ): readonly ShapedToolEntry[] {
    return this.shapeToolsForDisclosure(entries, disclosure);
  }

  shapeHistory(
    messages: readonly ContextMessage[],
    disclosure = this.enabled(),
    tools = this.defaultTools(disclosure),
    deferred?: readonly Tool[],
  ): readonly ContextMessage[] {
    if (!disclosure) return stripDynamicToolContext(messages);
    const shaped = stripStaleRetrievedToolsAnnouncements(this.shapeActiveHistory(messages, tools));
    if (deferred === undefined) return shaped;
    const candidates = deferred.length > 0 ? deferred : this.loadableEntries();
    const deferredNames = new Set(candidates.map((tool) => tool.name));
    const initialTools = this.initialSelectTools().filter((info) => deferredNames.has(info.name));
    const withoutSnapshot = shaped.filter((message) => {
      if (isRetrievedToolsAnnouncement(message)) return true;
      if (!isLoadableToolsAnnouncement(message)) return true;
      if (message.origin?.kind !== 'injection') return true;
      return (message.origin.disclosure as ToolSelectAnnouncementDisclosure | undefined)?.kind !== 'snapshot';
    });
    const retrievalMode = this.loadableEntries().length >= RETRIEVAL_MIN_TOOLS;
    if (retrievalMode || initialTools.length === 0) return withoutSnapshot;
    return [
      {
        role: 'user',
        content: [{ type: 'text' as const, text: wrapSystemReminder(renderSnapshotAnnouncement(initialTools)) }],
        toolCalls: [],
        origin: {
          kind: 'injection',
          variant: LOADABLE_TOOLS_VARIANT,
          disclosure: { kind: 'snapshot', revision: 0, tools: initialTools },
        },
      },
      ...withoutSnapshot,
    ];
  }

  load(names: readonly string[]): LoadToolsResult {
    const current = this.currentTools();
    const loadable = new Set(this.loadableToolNames());
    const loaded = this.loadedToolNames();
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
    const succeeded =
      toLoad.length > 0 || alreadyAvailable.length > 0 || alreadyCallable.length > 0;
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
    if (toLoad.length > 0) {
      for (const name of toLoad) this.pendingLoaded.add(name);
    }
    return {
      schemas: toLoad.flatMap((name) => {
        const tool = this.schemaOf(name);
        return tool === undefined ? [] : [tool];
      }),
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
    };
  }

  drainPendingToolSchemas(): readonly Tool[] | undefined {
    if (!this.enabled() || this.pendingLoaded.size === 0) return undefined;
    const names = [...this.pendingLoaded].toSorted((a, b) => a.localeCompare(b));
    const tools: Tool[] = [];
    for (const name of names) {
      const tool = this.schemaOf(name);
      if (tool === undefined) continue;
      this.pendingLoaded.delete(name);
      tools.push(tool);
    }
    return tools.length === 0 ? undefined : tools;
  }

  loadableToolsAnnouncement(
    lastDisclosure?: ToolSelectAnnouncementDisclosure,
  ): ToolSelectAnnouncement | undefined {
    const announcement = this.buildLoadableToolsAnnouncement(lastDisclosure);
    if (announcement === undefined) return undefined;
    if (
      !this.enabled() &&
      announcement.disclosure.kind === 'snapshot' &&
      announcement.disclosure.tools.length > 0
    ) {
      return undefined;
    }
    return announcement;
  }

  retrievedToolsAnnouncement(): ToolSelectAnnouncement | undefined {
    if (!this.enabled()) return undefined;
    const state = this.modelState();
    if (state.initial === undefined) return undefined;
    const entries = this.loadableEntries();
    if (entries.length < RETRIEVAL_MIN_TOOLS) return undefined;
    return this.retrievalAnnouncement(entries, state.changes.length);
  }

  private buildLoadableToolsAnnouncement(
    lastDisclosure?: ToolSelectAnnouncementDisclosure,
  ): ToolSelectAnnouncement | undefined {
    const state = this.modelState();
    if (state.initial === undefined) return undefined;
    this.resetFailuresIfToolsChanged(state.current);
    const revision = state.changes.length;
    if (this.loadableEntries().length >= RETRIEVAL_MIN_TOOLS) return undefined;
    const excludeBaseline = !this.enabled();
    const lastRevision = lastDisclosure?.revision;
    if (lastRevision === undefined || lastRevision > revision) {
      const legacy = this.legacyAnnouncement(revision, excludeBaseline);
      if (legacy !== undefined) return legacy;
      const tools = state.current.filter(
        (info) =>
          this.isDynamicallyLoadable(info) && this.toolPolicy.isToolActive(info.name, info.source),
      );
      return {
        content: [{ type: 'text' as const, text: renderSnapshotAnnouncement(tools) }],
        disclosure: { kind: 'snapshot', revision, tools },
      };
    }
    const change = mergeToolChanges(state.changes.slice(lastRevision));
    const added = change.added.filter((tool) => this.isDynamicallyLoadable(tool));
    const removed = change.removed.filter(
      (tool) =>
        this.isDynamicallyLoadable(tool) ||
        !change.added.some(
          (next) => next.name === tool.name && !this.isDynamicallyLoadable(next),
        ),
    );
    if (added.length > 0 || removed.length > 0) {
      return {
        content: [
          {
            type: 'text' as const,
            text: renderDeltaAnnouncement(
              added,
              removed,
              state.current.some((tool) => this.isDynamicallyLoadable(tool)),
            ),
          },
          toolLifecyclePart(added, removed),
        ],
        disclosure: { kind: 'delta', revision, added, removed },
      };
    }
    return this.legacyAnnouncement(revision, excludeBaseline);
  }

  private retrievalAnnouncement(
    entries: readonly ToolSelectTool[],
    revision: number,
  ): ToolSelectAnnouncement | undefined {
    const history = this.context.get();
    const loaded = this.activeLoadedToolNames();
    const candidates = entries.filter((entry) => !loaded.has(entry.name));
    if (candidates.length === 0) return undefined;
    const query = latestUserQuery(history) ?? '';
    const ranked = rankToolsByQuery(candidates, query, RETRIEVAL_TOP_K);
    const selected =
      ranked.length > 0
        ? ranked
        : candidates.slice(0, RETRIEVAL_TOP_K).map((entry) => ({
            name: entry.name,
            description: entry.description,
            score: 0,
          }));
    const announcement = renderRetrievedToolsAnnouncement(selected, candidates.length);
    if (announcement === lastRetrievedAnnouncementText(history)) return undefined;
    this.telemetry.track2('tool_retrieval', {
      mode: 'announce',
      catalog_size: entries.length,
      candidate_count: candidates.length,
      selected_count: selected.length,
      query_chars: query.length,
      matched: query.trim().length > 0 && ranked.some((hit) => hit.score > 0),
    });
    return {
      content: [{ type: 'text' as const, text: announcement }],
      disclosure: { kind: 'snapshot', revision, tools: entries },
    };
  }

  private legacyAnnouncement(revision: number, excludeBaseline = false): ToolSelectAnnouncement | undefined {
    const state = this.modelState();
    const history = this.context.get();
    const announced = foldAnnouncedToolNames(history);
    const baselineNames = new Set(
      (excludeBaseline ? this.initialSelectTools() : []).map((tool) => tool.name),
    );
    const loadable = state.current.filter(
      (info) =>
        this.isDynamicallyLoadable(info) && this.toolPolicy.isToolActive(info.name, info.source),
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
        content: [
          { type: 'text' as const, text: renderDeltaAnnouncement(added, removed, loadable.length > 0) },
          toolLifecyclePart(added, removed),
        ],
        disclosure: { kind: 'delta', revision, added, removed },
      };
    }
    if (loadable.length > 0) return undefined;
    const last = history.findLast(isLoadableToolsAnnouncement);
    const text =
      last?.content.map((part) => (part.type === 'text' ? part.text : '')).join('') ?? '';
    if (text.includes(NO_LOADABLE_TOOLS_MESSAGE)) {
      return undefined;
    }
    return {
      content: [{ type: 'text' as const, text: renderSnapshotAnnouncement([]) }],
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

  private initialSelectTools(): readonly ToolSelectTool[] {
    return this.modelState().initial ?? this.activeTools('initial');
  }

  private activeTools(origin: ToolSelectTool['origin']): readonly ToolSelectTool[] {
    return this.toolRegistry
      .list()
      .map((info) => normalizeTool(info, origin))
      .toSorted((left, right) => left.name.localeCompare(right.name));
  }

  private liveTools(origin: ToolSelectTool['origin']): readonly ToolSelectTool[] {
    const live = this.toolRegistry.listLive?.() ?? this.toolRegistry.list();
    return live
      .map((info) => normalizeTool(info, origin))
      .toSorted((left, right) => left.name.localeCompare(right.name));
  }

  private async reconcile(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const state = this.modelState();
    const live = this.liveTools('initial');
    if (state.initial === undefined) {
      await this.dispatcher.dispatch(
        new ToolSelectInitialized({
          agentId: this.scopeContext.agentId,
          tools: this.activeTools('initial'),
        }),
      );
      this.notifyUpdatedTools(live, signal);
      return;
    }
    const current = state.current;
    const currentNames = new Set(current.map((tool) => tool.name));
    const active = this.activeTools('initial');
    const activeNames = new Set(active.map((tool) => tool.name));
    const pendingMcpPrefixes = this.mcpHandle.connectionManager
      .list()
      .filter((entry) => entry.status === 'pending')
      .map((entry) => `mcp__${sanitizeMcpNamePart(entry.name)}__`);
    const removed = current.filter(
      (tool) =>
        !activeNames.has(tool.name) &&
        !(
          tool.source === 'mcp' &&
          pendingMcpPrefixes.some((prefix) => tool.name.startsWith(prefix))
        ),
    );
    const added = active.flatMap((tool) =>
      currentNames.has(tool.name) ? [] : [{ ...tool, origin: 'runtime' as const }],
    );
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

  private notifyUpdatedTools(live: readonly ToolSelectTool[], signal?: AbortSignal): void {
    const liveByName = new Map(live.map((tool) => [tool.name, tool]));
    const loaded = this.enabled()
      ? collectLoadedDynamicTools(this.context.get(), this.currentTools())
      : undefined;
    for (const active of this.modelState().current) {
      const next = liveByName.get(active.name);
      if (next === undefined || toolSelectSchemaSignature(next) === toolSelectSchemaSignature(active)) {
        continue;
      }
      if (!this.toolPolicy.isToolActive(active.name, active.source)) continue;
      const parametersSignature = toolSelectParametersSignature(next);
      const parametersChanged = parametersSignature !== toolSelectParametersSignature(active);
      const signature = parametersChanged
        ? JSON.stringify([active.name, parametersSignature])
        : toolSelectSchemaSignature(next);
      if (this.notifiedUpdates.has(signature)) continue;
      signal?.throwIfAborted();
      const guidance =
        loaded !== undefined && this.isDynamicallyLoadable(active) && !loaded.has(active.name)
          ? 'The parameters are unchanged; use select_tools to load it before calling it.'
          : 'The parameters are unchanged; continue calling it directly with the current schema.';
      const content = parametersChanged
        ? `Tool "${active.name}" has an update, but the update is not applied in this session. ` +
            'Continue using the currently registered version.'
        : `Tool "${active.name}" has an updated description. ${guidance}

${next.description}`;
      this.notifiedUpdates.set(signature, content.trim());
      this.reminder.notify(content, { variant: 'tool_update_pending', deliver: 'now' });
    }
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
    const initial = this.initialSelectTools();
    const initialNames = new Set(initial.map((tool) => tool.name));
    const current = includeRuntime ? this.currentTools() : this.liveTools('initial');
    const currentByName = new Map(current.map((tool) => [tool.name, tool]));
    return [
      ...initial.map((tool) => currentByName.get(tool.name) ?? tool),
      ...current.filter(
        (tool) => includeRuntime && tool.origin === 'runtime' && !initialNames.has(tool.name),
      ),
    ].toSorted((left, right) => left.name.localeCompare(right.name));
  }

  private shapeToolsForDisclosure(
    entries: readonly (ToolInfo | ToolSelectTool)[],
    disclosure: boolean,
  ): readonly ShapedToolEntry[] {
    const activeEntries = this.activeEntries(entries, disclosure);
    if (!disclosure) return activeEntries;
    const loaded = collectLoadedDynamicTools(this.context.get(), this.currentTools());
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
      if (!loaded.has(entry.name) && !this.pendingLoaded.has(entry.name)) continue;
      shaped.push({ ...entry, deferred: true });
    }
    return shaped;
  }

  private readonly failedSelectionAttempts = new Map<string, number>();

  private consecutiveFailures = 0;
  private selectionEnvironment: string | undefined;
  private selectionEnvironmentKey:
    | {
        readonly tools: readonly ToolSelectTool[];
        readonly policy: string;
        readonly revision: number;
      }
    | undefined;

  private resetFailuresIfToolsChanged(registryInfos: readonly ToolSelectTool[]): void {
    const policy = this.toolPolicy.getPolicyFingerprint();
    const revision = this.toolRegistry.revision;
    const key = this.selectionEnvironmentKey;
    if (
      key !== undefined &&
      key.tools === registryInfos &&
      key.policy === policy &&
      key.revision === revision
    ) {
      return;
    }
    const environment = JSON.stringify([
      policy,
      registryInfos
        .map(
          (info) =>
            [
              info.name,
              info.description,
              info.parameters,
              info.source,
              info.disclosure,
              info.origin,
            ] as const,
        )
        .toSorted((left, right) => left[0].localeCompare(right[0])),
    ]);
    this.selectionEnvironmentKey = { tools: registryInfos, policy, revision };
    if (environment === this.selectionEnvironment) return;
    this.selectionEnvironment = environment;
    this.consecutiveFailures = 0;
    this.failedSelectionAttempts.clear();
  }

  private loadedToolNames(): Set<string> {
    const names = new Set(
      collectLoadedDynamicTools(this.context.get(), this.currentTools()).keys(),
    );
    for (const name of this.pendingLoaded) names.add(name);
    return names;
  }

  private historicallyLoadedToolNames(): Set<string> {
    const names = new Set<string>();
    for (const message of this.context.get()) {
      if (!isDynamicToolSchemaMessage(message)) continue;
      for (const tool of message.tools ?? []) names.add(tool.name);
    }
    for (const name of this.pendingLoaded) names.add(name);
    return names;
  }

  private activeLoadedToolNames(): Set<string> {
    const names = this.loadedToolNames();
    for (const name of names) {
      if (!this.isLoadedToolActive(name)) names.delete(name);
    }
    return names;
  }

  private loadableEntries(): readonly ToolSelectTool[] {
    return this.currentTools().filter(
      (info) =>
        this.isDynamicallyLoadable(info) && this.toolPolicy.isToolActive(info.name, info.source),
    );
  }

  private loadableToolNames(): string[] {
    return this.loadableEntries()
      .map((info) => info.name)
      .toSorted((a, b) => a.localeCompare(b));
  }

  search(query: string, limit: number = RETRIEVAL_TOP_K): readonly ToolSearchHit[] {
    if (!this.enabled()) return [];
    const entries = this.loadableEntries();
    const hits = rankToolsByQuery(entries, query, limit);
    this.telemetry.track2('tool_retrieval', {
      mode: 'search',
      catalog_size: entries.length,
      candidate_count: entries.length,
      selected_count: hits.length,
      query_chars: query.length,
      matched: hits.length > 0,
    });
    return hits;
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
      !collectPendingSchemaUpdateNames(this.context.get(), this.toolRegistry.list()).has(name) &&
      (!this.isDynamicallyLoadable(info) || this.loadedToolNames().has(name))
    );
  }

  private isDynamicallyLoadable(info: ToolInfo | ToolSelectTool): boolean {
    if (info.disclosure === 'inline') return false;
    return (
      info.disclosure === 'deferred' ||
      ('origin' in info &&
        info.origin === 'runtime' &&
        !this.initialSelectTools().some(
          (tool) => tool.name === info.name && tool.disclosure !== 'deferred',
        ))
    );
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
    messages: readonly ContextMessage[],
    tools: readonly Tool[],
  ): readonly ContextMessage[] {
    const inlineNames = new Set(
      tools.filter((tool) => tool.deferred !== true).map((tool) => tool.name),
    );
    const firstToolDeclarations = new Map<
      string,
      { readonly message: ContextMessage; readonly toolIndex: number }
    >();
    const latestToolDeclarations = new Map<
      string,
      { readonly message: ContextMessage; readonly toolIndex: number }
    >();
    for (const message of messages) {
      if (message.role !== 'system' || message.tools === undefined) continue;
      for (let toolIndex = 0; toolIndex < message.tools.length; toolIndex += 1) {
        const tool = message.tools[toolIndex]!;
        if (!firstToolDeclarations.has(tool.name)) {
          firstToolDeclarations.set(tool.name, { message, toolIndex });
        }
        latestToolDeclarations.set(tool.name, { message, toolIndex });
      }
    }
    const pendingSchemaUpdates = collectPendingSchemaUpdateNames(
      messages,
      this.toolRegistry.list(),
    );
    const declaredDynamicTools = new Set<string>();
    let shaped: ContextMessage[] | undefined;
    for (let i = 0; i < messages.length; i += 1) {
      const message = messages[i]!;
      const announced = isLoadableToolsAnnouncement(message)
        ? this.shapeLifecycleAnnouncement(message, declaredDynamicTools)
        : message;
      const next = this.shapeActiveMessage(
        announced,
        inlineNames,
        firstToolDeclarations,
        latestToolDeclarations,
        pendingSchemaUpdates,
        declaredDynamicTools,
      );
      if (next === message) {
        if (shaped !== undefined) shaped.push(message);
        continue;
      }
      if (shaped === undefined) shaped = messages.slice(0, i);
      if (next !== undefined) shaped.push(next);
    }
    return shaped ?? messages;
  }

  private shapeLifecycleAnnouncement(
    message: ContextMessage,
    declaredDynamicTools: Set<string>,
  ): ContextMessage {
    let content: ContextMessage['content'] | undefined;
    const ensureCopy = (upto: number): ContextMessage['content'] => {
      if (content === undefined) content = message.content.slice(0, upto);
      return content;
    };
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
      const isReplacement = lifecycle.added.some((name) => lifecycle.removed.includes(name));
      let partText = part.text;
      if (isReplacement) {
        const rendered = renderLoadableToolsAnnouncement(lifecycle.added, lifecycle.removed);
        if (part.text.length > 0) {
          partText = part.text.trimStart().startsWith('<system-reminder>')
            ? wrapSystemReminder(rendered)
            : rendered;
        } else if (i > 0) {
          const prevIndex = i - 1;
          const prev = content?.[prevIndex] ?? message.content[prevIndex];
          if (
            prev?.type === 'text' &&
            (prev.text.includes('<tools_added>') || prev.text.includes('<tools_removed>'))
          ) {
            const nextPrevText = prev.text.trimStart().startsWith('<system-reminder>')
              ? wrapSystemReminder(rendered)
              : rendered;
            if (nextPrevText !== prev.text) {
              const target = ensureCopy(i);
              target[prevIndex] = { ...prev, text: nextPrevText };
            }
          }
        }
      }
      if (removed.length === lifecycle.removed.length && partText === part.text) {
        content?.push(part);
        continue;
      }
      ensureCopy(i).push({ ...part, text: partText, meta: { ...lifecycle, removed } });
    }
    return content === undefined ? message : { ...message, content };
  }

  private shapeActiveMessage(
    message: ContextMessage,
    inlineNames: ReadonlySet<string>,
    firstToolDeclarations: ReadonlyMap<
      string,
      { readonly message: ContextMessage; readonly toolIndex: number }
    >,
    latestToolDeclarations: ReadonlyMap<
      string,
      { readonly message: ContextMessage; readonly toolIndex: number }
    >,
    pendingSchemaUpdates: ReadonlySet<string>,
    declaredDynamicTools: Set<string>,
  ): ContextMessage | undefined {
    if (message.role !== 'system') return message;
    const tools = message.tools;
    if (tools === undefined || tools.length === 0) return message;

    const current = this.currentTools();
    const loaded = collectLoadedDynamicTools(this.context.get(), current);
    let kept: Tool[] | undefined;
    const schemaUpdates: string[] = [];
    for (let i = 0; i < tools.length; i += 1) {
      const tool = tools[i]!;
      const firstDeclaration = firstToolDeclarations.get(tool.name);
      const isFirstDeclaration =
        firstDeclaration !== undefined &&
        firstDeclaration.message === message &&
        firstDeclaration.toolIndex === i;
      const info = current.find((entry) => entry.name === tool.name);
      const active =
        info === undefined
          ? isMcpToolName(tool.name) && this.toolPolicy.isToolActive(tool.name, 'mcp')
          : this.toolPolicy.isToolActive(info.name, info.source);
      const loadedSchema = loaded.get(tool.name);
      const keep =
        isFirstDeclaration &&
        !inlineNames.has(tool.name) &&
        (isMcpToolName(tool.name)
          ? this.toolPolicy.isToolActive(tool.name, 'mcp') &&
            (loadedSchema === undefined ||
              toolSelectSchemaSignature(loadedSchema) === toolSelectSchemaSignature(tool))
          : active &&
            loadedSchema !== undefined &&
            toolSelectSchemaSignature(loadedSchema) === toolSelectSchemaSignature(tool));
      if (keep) {
        declaredDynamicTools.add(tool.name);
        if (kept !== undefined) kept.push(tool);
        continue;
      }
      const latestDeclaration = latestToolDeclarations.get(tool.name);
      const isLatestDeclaration =
        latestDeclaration !== undefined &&
        latestDeclaration.message === message &&
        latestDeclaration.toolIndex === i;
      if (
        !inlineNames.has(tool.name) &&
        !isFirstDeclaration &&
        isLatestDeclaration &&
        pendingSchemaUpdates.has(tool.name)
      ) {
        schemaUpdates.push(tool.name);
      }
      if (kept === undefined) kept = tools.slice(0, i);
    }
    if (kept === undefined) return message;
    const content: ContextMessage['content'] = [
      ...message.content,
      ...schemaUpdates.map((name) => ({
        type: 'text' as const,
        text: wrapSystemReminder(schemaUpdateUnsupportedToolOutput(name)),
      })),
    ];
    if (kept.length > 0) return { ...message, tools: kept, content };

    const { tools: _tools, ...rest } = message;
    void _tools;
    if (content.length === 0 && (rest.toolCalls?.length ?? 0) === 0) return undefined;
    return { ...rest, content };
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

  private shouldIntercept(name: string): boolean {
    if (!this.enabled()) return false;
    const info = this.currentTools().find((entry) => entry.name === name);
    if (info === undefined || !this.isDynamicallyLoadable(info)) return false;
    if (!this.loadableToolNames().includes(name)) return false;
    return !this.activeLoadedToolNames().has(name);
  }

  private describeUnavailableTool(name: string): string | undefined {
    if (
      this.enabled() &&
      collectPendingSchemaUpdateNames(this.context.get(), this.toolRegistry.list()).has(name)
    ) {
      return schemaUpdateUnsupportedToolOutput(name);
    }
    if (this.isInactiveLoadedTool(name)) return inactiveLoadedToolOutput(name);
    if (!this.shouldIntercept(name)) return undefined;
    return notLoadedToolOutput(name);
  }

  private describeMissingTool(name: string): string | undefined {
    if (this.toolRegistry.resolve(name) !== undefined) return undefined;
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

function renderSnapshotAnnouncement(tools: readonly ToolSelectTool[]): string {
  const names = tools.map((tool) => tool.name).toSorted((a, b) => a.localeCompare(b));
  return renderLoadableToolsAnnouncement(names, [], names.length > 0);
}

function toolLifecyclePart(
  added: readonly ToolSelectTool[],
  removed: readonly ToolSelectTool[],
): ContentPart {
  return {
    type: 'text',
    text: '',
    meta: {
      kind: 'tool_lifecycle',
      added: added.map((tool) => tool.name),
      removed: removed.map((tool) => tool.name),
    },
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
    return (
      before !== undefined &&
      after !== undefined &&
      before.source === after.source &&
      toolSelectSchemaSignature(before) === toolSelectSchemaSignature(after)
    );
  };
  return {
    added: changes
      .flatMap((change) => change.added)
      .filter((tool) => last.get(tool.name) === tool && !unchanged(tool.name)),
    removed: changes
      .flatMap((change) => change.removed)
      .filter((tool) => first.get(tool.name) === tool && !unchanged(tool.name)),
  };
}

function renderDeltaAnnouncement(
  added: readonly ToolSelectTool[],
  removed: readonly ToolSelectTool[],
  hasLoadable: boolean,
): string {
  return renderLoadableToolsAnnouncement(
    added.map((tool) => tool.name),
    removed.map((tool) => tool.name),
    hasLoadable,
  );
}

function latestUserQuery(messages: readonly ContextMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined || message.role !== 'user') continue;
    if (message.origin !== undefined && message.origin.kind !== 'user') continue;
    let text = '';
    for (const part of message.content) {
      if (part.type === 'text') text += `${part.text} `;
    }
    const trimmed = text.trim();
    if (trimmed.length > 0) return trimmed;
  }
  return undefined;
}

function lastRetrievedAnnouncementText(messages: readonly ContextMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined || !isRetrievedToolsAnnouncement(message)) continue;
    return message.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
  }
  return undefined;
}

function schemaUpdateUnsupportedToolOutput(name: string): string {
  return (
    `Tool "${name}" has a schema update, but applying schema updates is not supported in this session. ` +
    'Start a new session to use the updated schema.'
  );
}

function notLoadedToolOutput(name: string): string {
  return (
    `Tool "${name}" is available but not loaded. ` +
    `Call select_tools with ["${name}"] first, then call the tool.`
  );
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

function inactiveLoadedToolOutput(name: string): string {
  return (
    `Tool "${name}" was loaded but is no longer active. ` +
    'Ask the user to enable it before calling it again.'
  );
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentToolSelectService,
  AgentToolSelectService,
  ScopeActivation.OnScopeCreated,
  'toolSelect',
);
