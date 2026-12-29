import { IInstantiationService } from '@moonshot-ai/agent-core-v2/_base/di/instantiation';
import type { IDisposable } from '@moonshot-ai/agent-core-v2/_base/di/lifecycle';
import { Service } from '@moonshot-ai/agent-core-v2/_base/di/service';
import { Emitter } from '@moonshot-ai/agent-core-v2/_base/event';
import { IAgentLoopService } from '@moonshot-ai/agent-core-v2/agent/loop/loop';
import { onCoreTurnLifecycle } from '@moonshot-ai/agent-core-v2/agent/loop/coreLoopEvent';
import { ISessionMediaStore } from '@moonshot-ai/agent-core-v2/agent/media/sessionMediaStore';
import { IImageLimitsService } from '@moonshot-ai/agent-core-v2/agent/media/imageLimits';
import { mcpResultToToolResultData, mcpResultToToolReturn } from '@moonshot-ai/agent-core-v2/features/mcp/agent/output';
import { IAgentProfileService } from '@moonshot-ai/agent-core-v2/agent/profile/profile';
import { IAgentScopeContext } from '@moonshot-ai/agent-core-v2/agent/scopeContext/scopeContext';
import { IAgentToolExecutorService, type AgentCoreTool, type AgentToolDecisionContext } from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutor';
import { IAgentToolResultPipelineService } from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolResultPipeline';
import {
  didExecuteContextOf,
  rejectedToolResult,
  rejectToolCall,
  type ToolDidExecuteContext,
} from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolResult';
import { IAgentToolRegistryService } from '@moonshot-ai/agent-core-v2/agent/toolRegistry/toolRegistry';
import { IAgentToolPolicyService } from '@moonshot-ai/agent-core-v2/agent/toolPolicy/toolPolicy';
import { IAgentToolSelectService } from '@moonshot-ai/agent-core-v2/features/toolSelect/toolSelect';
import { IConfigService } from '@moonshot-ai/agent-core-v2/app/config/config';
import { IEventBus } from '@moonshot-ai/agent-core-v2/app/event/eventBus';
import { MCP_SECTION, type McpSection } from '@moonshot-ai/agent-core-v2/features/mcp/app/mcpConfig/configSection';
import { ITelemetryService } from '@moonshot-ai/agent-core-v2/app/telemetry/telemetry';
import { IAgentReminderService } from '@moonshot-ai/agent-core-v2/features/reminder/reminderService';
import type { ContextInjectionContext } from '@moonshot-ai/agent-core-v2/features/reminder/types';
import { IAgentLifecycleService, MAIN_AGENT_ID } from '@moonshot-ai/agent-core-v2/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '@moonshot-ai/agent-core-v2/session/sessionContext/sessionContext';

import { ISessionProjectService } from '@moonshot-ai/agent-core-v2/features/project/projectSession';
import { subagentParentAgentId } from '@moonshot-ai/agent-core-v2/session/agentLifecycle/subagentMetadata';
import { BrowserMainTurns } from './browser-main-turn';
import { isReadOnlyBrowserRequest } from './browser-tool-definition';
import {
  ISessionHostBrowserService,
  type HostBrowserRunRequest,
  type IAgentHostBrowserService,
  type IHostBrowser,
} from './browser-host-contract';

export const HOST_BROWSER_REMINDER_VARIANT = 'desktop_browser';
export const HOST_BROWSER_DIALOGS_REMINDER_VARIANT = 'desktop-browser-dialogs';

export const HOST_BROWSER_DEFAULT_TIMEOUT_MS = 60_000;

async function withDeadline<T>(timeoutMs: number, parent: AbortSignal, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const deadline = new AbortController();
  const signal = AbortSignal.any([parent, deadline.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)));
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => deadline.abort(new Error('MCP error -32001: Request timed out')), timeoutMs);
  });
  try {
    signal.throwIfAborted();
    return await Promise.race([run(signal), stopped]);
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
  }
}

interface HostBrowserDisclosure {
  readonly enabled: boolean;
}

export function blockedHostBrowserGuidance(
  host: Pick<IHostBrowser, 'tool' | 'messages'>,
  context: ToolDidExecuteContext,
  allowed: boolean,
): string | undefined {
  const name = context.toolCall.name;
  const output = context.result.output;
  if (name !== host.tool.name || typeof output !== 'string') return undefined;
  if (output.includes(host.messages.unavailableNotice)) return undefined;
  if (!allowed && output.startsWith(`Tool "${name}" not found`)) return host.messages.controlOffGuidance;
  if (output.startsWith(`Tool "${name}" is disabled by the active tool policy`)) {
    return host.messages.describeToolPolicy(`The tool policy of this agent does not allow \`${name}\`, so the built-in browser is unavailable here.`);
  }
  if (context.outcome === 'vetoed' && output.startsWith(`Tool "${name}" was not run because the user rejected the approval request.`)) {
    return host.messages.describeRejectedApproval(output);
  }
  return undefined;
}

export class AgentHostBrowserService extends Service implements IAgentHostBrowserService {
  declare readonly _serviceBrand: undefined;

  private registration: IDisposable | undefined;
  private readonly mainTurns = new BrowserMainTurns();
  private projectOwned = false;

  constructor(
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @ISessionHostBrowserService private readonly session: ISessionHostBrowserService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scope: IAgentScopeContext,
    @IAgentToolRegistryService private readonly registry: IAgentToolRegistryService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentReminderService reminders: IAgentReminderService,
    @IAgentToolExecutorService executor: IAgentToolExecutorService,
    @IAgentToolResultPipelineService resultPipeline: IAgentToolResultPipelineService,
    @IEventBus eventBus: IEventBus,
    @ISessionMediaStore private readonly attachmentStore: ISessionMediaStore,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IConfigService private readonly configService: IConfigService,
    @IImageLimitsService private readonly imageLimits: IImageLimitsService,
  ) {
    super();
    const host = session.host;
    const sessionId = sessionContext.sessionId;
    this._register(registry.reserve(host.tool.name));
    const squatter = registry.listReferences().find((ref) => ref.name === host.tool.name && ref.source === 'mcp');
    if (squatter !== undefined) registry.unregister(host.tool.name);
    this._register(reminders.register(HOST_BROWSER_REMINDER_VARIANT, (context: ContextInjectionContext<HostBrowserDisclosure>) => {
      if (this.isBrowserToolDenied(host.tool.name)) return undefined;
      const enabled = session.available();
      if (context.lastInjection !== undefined && context.lastDisclosure?.enabled === enabled) return undefined;
      const enabledReminder = this.loadsToolsOnDemand() ? host.messages.enabledReminder : host.messages.directReminder;
      return { content: enabled ? enabledReminder : host.messages.disabledReminder, disclosure: { enabled } };
    }));
    this._register(executor.registerHook({
      starting: (context) => this.refuseAfterTakeover(host, context),
    }));
    this._register(resultPipeline.registerResultReplacement((context) => {
      const guidance = blockedHostBrowserGuidance(host, didExecuteContextOf(context), session.available());
      return guidance === undefined ? undefined : rejectedToolResult(context, guidance);
    }));
    if (this.isFirstClassBrowserAgent()) {
      this._register(reminders.register(HOST_BROWSER_DIALOGS_REMINDER_VARIANT, async (context: ContextInjectionContext) => {
        if (!context.isNewTurn || this.isBrowserToolDenied(host.tool.name)) return undefined;
        return host.dialogReminder(sessionId, ...this.ownerArgument());
      }));
      this._register(onCoreTurnLifecycle(eventBus, {
        onStarted: (turnId) => {
          this.mainTurns.start(turnId);
          this.projectOwned = this.pageOwnerId() !== undefined;
          host.observeMainTurn(sessionId, turnId, ...this.ownerArgument());
        },
        onEnded: (event) => {
          this.mainTurns.finish(event.turnId);
          this.finishAgentTurn(host);
        },
      }));
      this._register({ dispose: () => {
        this.mainTurns.finish();
        this.finishAgentTurn(host);
      } });
    }
    if (this.isSubagent()) {
      const { agentId, generation } = scope.agentContext;
      const stateChanged = this._register(new Emitter<void>());
      host.attachSubagent(sessionId, {
        agentId,
        generation,
        onDidChangeState: stateChanged.event,
        state: () => {
          try {
            const snapshot = this.loop.snapshot();
            const profile = this.instantiation.invokeFunction((accessor) => accessor.get(IAgentProfileService)).data().profileName;
            return { running: snapshot.state === 'running', turnId: snapshot.activeTurnId, profile, eligible: profile !== 'explore' };
          } catch {
            return { running: false, eligible: false };
          }
        },
      });
      this._register(onCoreTurnLifecycle(eventBus, {
        onStarted: () => stateChanged.fire(),
        onEnded: (event) => {
          stateChanged.fire();
          host.finishSubagentTurn(sessionId, { agentId, generation, turnId: event.turnId });
        },
      }));
      this._register({ dispose: () => host.closeSubagent(sessionId, agentId, generation) });
    }
    this._register(session.onDidChangeAvailability(() => this.syncTool(host)));
    this._register({ dispose: () => this.registration?.dispose() });
    this.syncTool(host);
  }

  private isFirstClassBrowserAgent(): boolean {
    return this.scope.agentId === MAIN_AGENT_ID || this.scope.meta?.type === 'independent';
  }

  private pageOwnerId(): string | undefined {
    try {
      return this.instantiation.invokeFunction((accessor) => {
        if (accessor.get(ISessionProjectService).projectId === undefined) return undefined;
        if (this.isFirstClassBrowserAgent()) return this.scope.agentId;
        if (!this.isSubagent()) return undefined;
        const lifecycle = accessor.get(IAgentLifecycleService);
        const seen = new Set<string>([this.scope.agentId]);
        let parentId = subagentParentAgentId(this.scope.meta);
        while (parentId !== undefined && parentId !== MAIN_AGENT_ID && !seen.has(parentId)) {
          seen.add(parentId);
          const meta = lifecycle.handleOf(parentId)?.accessor.get(IAgentScopeContext).meta;
          if (meta?.type === 'independent') return parentId;
          parentId = subagentParentAgentId(meta);
        }
        return MAIN_AGENT_ID;
      });
    } catch {
      return undefined;
    }
  }

  private ownerArgument(): [] | [string] {
    const ownerId = this.pageOwnerId();
    return ownerId === undefined ? [] : [ownerId];
  }

  private finishAgentTurn(host: IHostBrowser): void {
    if (this.projectOwned) host.finishAgentTurn(this.sessionContext.sessionId, this.scope.agentId);
  }

  private isBrowserToolDenied(toolName: string): boolean {
    try {
      return this.instantiation.invokeFunction((accessor) =>
        accessor.get(IAgentToolPolicyService).isToolDenied(toolName, 'mcp'),
      );
    } catch {
      return false;
    }
  }

  private isSubagent(): boolean {
    const meta = this.scope.meta;
    return this.scope.agentId !== MAIN_AGENT_ID && meta?.type === 'sub' && meta.labels?.['btw'] !== 'true';
  }

  private loadsToolsOnDemand(): boolean {
    try {
      return this.instantiation.invokeFunction((accessor) => accessor.get(IAgentToolSelectService)).enabled();
    } catch {
      return true;
    }
  }

  private syncTool(host: IHostBrowser): void {
    if (!this.session.available()) {
      this.registration?.dispose();
      this.registration = undefined;
      return;
    }
    if (this.registration !== undefined || this.registry.resolve(host.tool.name) !== undefined) return;
    this.registration = this.registry.register(this.createTool(host), { source: 'mcp', disclosure: 'deferred' });
  }

  private toolTimeoutMs(): number {
    return this.configService.get<McpSection | undefined>(MCP_SECTION)?.toolTimeoutMs ?? HOST_BROWSER_DEFAULT_TIMEOUT_MS;
  }

  private browserRequest(args: unknown, turnId: number, signal: AbortSignal): HostBrowserRunRequest {
    const { agentId, generation } = this.scope.agentContext;
    const ownerId = this.pageOwnerId();
    return {
      sessionId: this.sessionContext.sessionId,
      ...(ownerId === undefined ? {} : { agentId: ownerId }),
      args,
      signal,
      imageMaxEdgePx: this.imageLimits.maxEdgePx(),
      ...(this.isSubagent() ? { run: { agentId, generation, turnId } } : {}),
    };
  }

  private async refuseAfterTakeover(host: IHostBrowser, context: AgentToolDecisionContext) {
    if (context.call.name !== host.tool.name || this.pageOwnerId() !== undefined) return undefined;
    const refusal = await host.refuseBeforeApproval(this.browserRequest(context.args, context.context.turnId, context.signal));
    if (refusal === undefined) return undefined;
    const data = await mcpResultToToolResultData(refusal, host.tool.name, {
      signal: context.signal,
      attachmentStore: this.attachmentStore,
      telemetry: this.telemetry,
      providerType: this.loop.getModelProviderType(),
    });
    return rejectToolCall(context, data);
  }

  private createTool(host: IHostBrowser): AgentCoreTool {
    const { name, description, parameters } = host.tool;
    return {
      name,
      description,
      parameters,
      prepare: () => ({
        type: 'execute',
        prepared: { approvalRule: name, isTrustedMcpReadOnly: isReadOnlyBrowserRequest },
      }),
      execute: async (ctx) => {
        const { args, signal } = ctx;
        const run = () => withDeadline(this.toolTimeoutMs(), signal, (deadlineSignal) => {
          const request = this.browserRequest(args, ctx.context.turnId, deadlineSignal);
          if (!this.isFirstClassBrowserAgent()) return host.run(request);
          return host.run({ ...request, ...this.mainTurns.bind(ctx.context.turnId, deadlineSignal) });
        });
        const request = this.browserRequest(args, ctx.context.turnId, signal);
        const { agentId } = request;
        const result = agentId === undefined ? await run() : await host.runHeld({
          ...request,
          agentId,
          ...(this.isFirstClassBrowserAgent() ? this.mainTurns.bind(ctx.context.turnId, signal) : {}),
        }, run);
        return mcpResultToToolReturn(ctx, result, name, {
          signal,
          attachmentStore: this.attachmentStore,
          telemetry: this.telemetry,
          providerType: this.loop.getModelProviderType(),
        });
      },
    };
  }
}
