import {
  type ContextInjectionContext,
  type ExecutableTool,
  IAgentEnvironmentService,
  IAgentLoopService,
  IAgentProfileService,
  IAgentReminderService,
  IAgentScopeContext,
  IAgentToolExecutorService,
  IAgentToolRegistryService,
  IAgentToolSelectService,
  IConfigService,
  type IDisposable,
  IEventBus,
  IInstantiationService,
  ISessionContext,
  ISessionMediaStore,
  ITelemetryService,
  type LegacyAfterContext,
  MAIN_AGENT_ID,
  MCP_SECTION,
  type McpSection,
  Service,
  type ToolDidExecuteContext,
  TurnEnded,
  environmentTempTarget,
  legacyDidExecuteContext,
  legacyRejectedResult,
  mcpResultToExecutableOutput,
} from '@moonshot-ai/agent-core-v2';

import { ISessionHostBrowserService, type IAgentHostBrowserService, type IHostBrowser } from './browser-host-contract';

export const HOST_BROWSER_REMINDER_VARIANT = 'desktop_browser';
export const HOST_BROWSER_DIALOGS_REMINDER_VARIANT = 'desktop-browser-dialogs';

export const HOST_BROWSER_DEFAULT_TIMEOUT_MS = 60_000;

async function withDeadline<T>(
  timeoutMs: number,
  parent: AbortSignal,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = new AbortController();
  const signal = AbortSignal.any([parent, deadline.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    onAbort = (): void => { reject(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason))); };
    signal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => { deadline.abort(new Error('MCP error -32001: Request timed out')); }, timeoutMs);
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

  constructor(
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @ISessionHostBrowserService private readonly session: ISessionHostBrowserService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IAgentScopeContext private readonly scope: IAgentScopeContext,
    @IAgentToolRegistryService private readonly registry: IAgentToolRegistryService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IAgentReminderService reminders: IAgentReminderService,
    @IAgentToolExecutorService executor: IAgentToolExecutorService,
    @IEventBus eventBus: IEventBus,
    @ISessionMediaStore private readonly attachmentStore: ISessionMediaStore,
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IConfigService private readonly configService: IConfigService,
  ) {
    super();
    const host = session.host;
    const sessionId = sessionContext.sessionId;
    this._register(registry.reserve(host.tool.name));
    this._register(reminders.register(HOST_BROWSER_REMINDER_VARIANT, (context: ContextInjectionContext<HostBrowserDisclosure>) => {
      const enabled = session.available();
      if (context.lastInjection !== undefined && context.lastDisclosure?.enabled === enabled) return;
      const enabledReminder = this.loadsToolsOnDemand() ? host.messages.enabledReminder : host.messages.directReminder;
      return { content: enabled ? enabledReminder : host.messages.disabledReminder, disclosure: { enabled } };
    }));
    this._register(executor.registerHook({
      afterExecute: (context: LegacyAfterContext) => {
        const guidance = blockedHostBrowserGuidance(host, legacyDidExecuteContext(context), session.available());
        return guidance === undefined ? undefined : legacyRejectedResult(context, guidance);
      },
    }));
    if (scope.agentId === MAIN_AGENT_ID) {
      this._register(reminders.register(HOST_BROWSER_DIALOGS_REMINDER_VARIANT, (context: ContextInjectionContext) => {
        if (!context.isNewTurn) return Promise.resolve<string | undefined>(void 0);
        return host.dialogReminder(sessionId);
      }));
    }
    if (this.isSubagent()) {
      const { agentId, generation } = scope.agentContext;
      host.attachSubagent(sessionId, {
        agentId,
        generation,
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
      this._register(eventBus.subscribe(TurnEnded, (event) => {
        host.finishSubagentTurn(sessionId, { agentId, generation, turnId: event.turnId });
      }));
      this._register({ dispose: (): void => { host.closeSubagent(sessionId, agentId, generation); } });
    }
    this._register(session.onDidChangeAvailability(() => { this.syncTool(host); }));
    this._register({ dispose: (): void => this.registration?.dispose() });
    this.syncTool(host);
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

  private createTool(host: IHostBrowser): ExecutableTool {
    const { name, description, parameters } = host.tool;
    const sessionId = this.sessionContext.sessionId;
    const { agentId, generation } = this.scope.agentContext;
    const subagent = this.isSubagent();
    return {
      name,
      description,
      parameters,
      resolveExecution: (args) => ({
        approvalRule: name,
        execute: async (context) => {
          const result = await withDeadline(this.toolTimeoutMs(), context.signal, (signal) => host.run({
            sessionId,
            args,
            signal,
            ...(subagent ? { run: { agentId, generation, turnId: context.turnId } } : {}),
          }));
          return mcpResultToExecutableOutput(result, name, {
            signal: context.signal,
            attachmentStore: this.attachmentStore,
            originals: environmentTempTarget(this.environment, 'original-images'),
            telemetry: this.telemetry,
            providerType: this.loop.getModelProviderType(),
          });
        },
      }),
    };
  }
}
