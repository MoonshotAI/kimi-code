import { join } from 'node:path';

import {
  agentContextOf,
  CompactionCompleted,
  grandTotal,
  IAgentFullCompactionService,
  IAgentLifecycleService,
  IAgentLoopService,
  IAgentPermissionModeService,
  IBootstrapService,
  IConfigService,
  IEventBus,
  IOAuthService,
  IOAuthToolkit,
  ISessionManager,
  ISessionMetadata,
  ISessionRequestAttributionService,
  ISessionTokenCountingService,
  ISessionUsageService,
  ITelemetryService,
  MAIN_AGENT_ID,
  onLoopEvent,
  onLoopTurnStarted,
  SubagentSpawned,
  turnStartFromFacts,
  type AgentMeta,
  type IAgentScopeHandle,
  type IDisposable,
  type ISessionScopeHandle,
  type Scope,
} from '@moonshot-ai/agent-core-v2';
import {
  ToolCallStarted,
  ToolResultEvent,
} from '@moonshot-ai/agent-core-v2/agent/toolExecutor/toolExecutorEvents';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';
import { kimiRegionProfile } from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';

import { ClientConfigClient } from '#/client-configs/node/client-configs';
import type {
  NpsReport,
  NpsStatusCheckResult,
  TailSurveyOffer,
  TailSurveyReport,
} from '#/session-rating/common/nps';
import {
  DEFAULT_SURVEY_POPUP_PAYLOAD,
  type SurveyPopupPayload,
} from '#/session-rating/common/survey-popup-config';
import type { RatingOffer } from '#/session-rating/common/types';
import {
  memorySharedSurveyStateStore,
  sharedSurveyStateFile,
  type SharedSurveyStateStore,
} from '#/session-rating/node/cooldown-store';
import {
  mountSessionRating,
  type RatingConfigFeed,
  type RatingEnvironment,
  type ResumedAgentSeed,
} from '#/session-rating/node/engine';
import type { SurveyEventName, SurveyEventProperties } from '#/session-rating/node/event-properties';
import { SessionRatingLedger } from '#/session-rating/node/ledger';
import {
  NpsAppearanceLedger,
  NpsSessionMount,
  type NpsConfigSource,
} from '#/session-rating/node/nps-engine';
import {
  CloudNpsConfigSource,
  NpsSubmissionStatusClient,
} from '#/session-rating/node/nps-kfc-client';
import {
  cloudSurveyPopupConfigFeed,
  SurveyPopupConfigFeed,
} from '#/session-rating/node/survey-popup-config-feed';
import { readSurveyTurnBaseline, type SurveyTurnBaseline } from '#/session-rating/node/survey-turns';
import {
  TailSurveyCoordinator,
  type TailSurveyEvaluateOptions,
} from '#/session-rating/node/tail-survey-coordinator';

export const SESSION_RATING_PREVIEW_ENV = 'KIMI_CODE_SESSION_RATING_PREVIEW';

const CLIENT_CONFIG_CACHE_DIR = join('cache', 'client-configs');

const PREVIEW_SURVEY_POPUP_PAYLOAD: SurveyPopupPayload = {
  ...DEFAULT_SURVEY_POPUP_PAYLOAD,
  probability: 1,
  min_time_before_feedback_ms: 0,
  min_user_turns_before_feedback: 0,
  min_time_between_feedback_ms: 0,
  min_user_turns_between_feedback: 0,
  min_time_between_global_feedback_ms: 0,
};

class LazyConfigFeed implements RatingConfigFeed {
  private feed: SurveyPopupConfigFeed | undefined;

  constructor(private readonly create: () => SurveyPopupConfigFeed) {}

  readyForEvaluation(): boolean {
    return this.current().readyForEvaluation();
  }

  payload(): SurveyPopupPayload {
    return this.current().payload();
  }

  private current(): SurveyPopupConfigFeed {
    this.feed ??= this.create();
    return this.feed;
  }
}

export interface SessionRatingHostOptions {
  readonly telemetryDisabled: () => boolean;
  readonly preview?: boolean;
  readonly fetchImpl?: typeof fetch;
  readonly npsConfig?: NpsConfigSource;
  readonly accessToken?: () => Promise<string | undefined>;
  readonly log?: (message: string, properties: Readonly<Record<string, unknown>>) => void;
}

interface MountedSession {
  readonly coordinator: TailSurveyCoordinator;
  readonly disposables: IDisposable[];
  readonly ready: () => Promise<void>;
  recover: boolean;
}

function isNpsReport(report: TailSurveyReport): report is NpsReport {
  return (
    report.type === 'nps_shown' ||
    report.type === 'nps_clicked' ||
    report.type === 'nps_dismiss' ||
    report.type === 'nps_abandon'
  );
}

export class SessionRatingHost implements IDisposable {
  private readonly sessions = new Map<string, MountedSession>();
  private readonly subscriptions: IDisposable[] = [];
  private readonly preview: boolean;
  private readonly config: RatingConfigFeed;
  private readonly stateStore: SharedSurveyStateStore;
  private readonly settings: IConfigService;
  private readonly ledger: SessionRatingLedger;
  private readonly npsLedger: NpsAppearanceLedger | undefined;
  private readonly npsConfigSource: NpsConfigSource | undefined;
  private readonly npsSubmissionClient: NpsSubmissionStatusClient | undefined;
  private readonly readAccessToken: () => Promise<string | undefined>;

  constructor(
    core: Scope,
    private readonly options: SessionRatingHostOptions,
  ) {
    const bootstrap = core.accessor.get(IBootstrapService);
    const rootTelemetry = core.accessor.get(ITelemetryService);
    this.settings = core.accessor.get(IConfigService);
    this.ledger = new SessionRatingLedger({ telemetryDisabled: options.telemetryDisabled });
    this.preview = options.preview === true;

    if (this.preview) {
      this.config = new SurveyPopupConfigFeed({
        peek: () => PREVIEW_SURVEY_POPUP_PAYLOAD,
        isFresh: () => true,
        region: () => '',
      });
      this.stateStore = memorySharedSurveyStateStore();
      this.readAccessToken = options.accessToken ?? (async () => undefined);
    } else {
      const auth = core.accessor.get(IOAuthService);
      const oauth = core.accessor.get(IOAuthToolkit);
      const providers = core.accessor.get(IProviderCatalogService);
      const resolveBaseUrl = (region: ReturnType<IOAuthService['getRegion']>): string =>
        bootstrap.getEnv('KIMI_CODE_BASE_URL') ??
        providers.getProviderConfig(KIMI_CODE_PROVIDER_NAME)?.baseUrl ??
        kimiRegionProfile(region).baseUrl;
      const client = new ClientConfigClient({
        region: () => auth.getRegion(),
        baseUrlFor: resolveBaseUrl,
        cacheDir: () => join(bootstrap.homeDir, CLIENT_CONFIG_CACHE_DIR),
      });
      this.readAccessToken =
        options.accessToken ??
        (async () => {
          await auth.getRegionAsync();
          const cached = await oauth.getCachedAccessToken();
          if (cached !== undefined) return cached;
          const managedOauth = providers.getProviderConfig(KIMI_CODE_PROVIDER_NAME)?.oauth;
          if (managedOauth === undefined) return undefined;
          return auth
            .resolveTokenProvider(KIMI_CODE_PROVIDER_NAME, managedOauth)
            ?.getAccessToken()
            .catch(() => undefined);
        });
      this.config = new LazyConfigFeed(() =>
        cloudSurveyPopupConfigFeed(client, this.readAccessToken),
      );
      this.stateStore = sharedSurveyStateFile(bootstrap.homeDir);
      const cloudNpsConfig =
        options.npsConfig ??
        new CloudNpsConfigSource(
          client,
          options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl },
        );
      this.npsConfigSource = cloudNpsConfig;
      this.npsSubmissionClient = new NpsSubmissionStatusClient({
        baseUrl: () => resolveBaseUrl(auth.getRegion()),
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
      });
      this.npsLedger = new NpsAppearanceLedger({
        stateStore: this.stateStore,
        config: cloudNpsConfig,
        submissionStatus: this.npsSubmissionClient,
        accessToken: this.readAccessToken,
        telemetryDisabled: options.telemetryDisabled,
        track: (event, properties, context) => {
          const scoped =
            context.sessionId.length > 0
              ? rootTelemetry.withContext({ session_id: context.sessionId })
              : rootTelemetry;
          scoped.track(event, { ...properties });
        },
      });
    }

    const manager = core.accessor.get(ISessionManager);
    const creating = manager.onWillCreateSession?.((event) => {
      event.onDidCreateScope((handle) => {
        this.mountSession(event.sessionId, handle);
      });
      event.onSessionDispose(() => {
        this.unmountSession(event.sessionId);
      });
    });
    const created = manager.onDidCreateSession?.((event) => {
      this.mountSession(event.sessionId, event.handle);
      const session = this.sessions.get(event.sessionId);
      if (session !== undefined) session.recover = event.source === 'reclaimed';
    });
    const closing = manager.onWillCloseSession?.((event) => {
      this.unmountSession(event.sessionId);
    });
    if (creating !== undefined) this.subscriptions.push(creating);
    if (created !== undefined) this.subscriptions.push(created);
    if (closing !== undefined) this.subscriptions.push(closing);
    for (const handle of manager.list()) this.mountSession(handle.id, handle);
  }

  async whenReady(sessionId: string): Promise<void> {
    await this.sessions.get(sessionId)?.ready();
  }

  evaluate(sessionId: string): RatingOffer | undefined {
    return this.sessions.get(sessionId)?.coordinator.evaluateSurveySync();
  }

  async evaluateTailSurvey(
    sessionId: string,
    options?: TailSurveyEvaluateOptions,
  ): Promise<TailSurveyOffer | undefined> {
    return this.sessions.get(sessionId)?.coordinator.evaluate(options);
  }

  async checkNpsStatus(sessionId: string, appearanceId: string): Promise<NpsStatusCheckResult> {
    if (this.npsLedger === undefined) return { status: 'withdrawn' };
    return this.npsLedger.checkStatus(sessionId, appearanceId);
  }

  report(sessionId: string, report: TailSurveyReport): void {
    if (isNpsReport(report)) {
      this.npsLedger?.report(sessionId, report);
      return;
    }
    this.ledger.report(sessionId, report);
  }

  dispose(): void {
    for (const subscription of this.subscriptions.splice(0)) subscription.dispose();
    for (const session of this.sessions.values()) {
      session.coordinator.end();
      for (const disposable of session.disposables) disposable.dispose();
    }
    this.sessions.clear();
    this.ledger.clear();
    this.npsLedger?.clear();
    this.npsSubmissionClient?.clear();
  }

  private mountSession(sessionId: string, handle: ISessionScopeHandle): void {
    if (this.sessions.has(sessionId)) return;
    const telemetry = handle.accessor.get(ITelemetryService).withContext({});
    const agents = handle.accessor.get(IAgentLifecycleService);
    let mainAgent: IAgentScopeHandle | undefined;
    let surveyBaseline: SurveyTurnBaseline | undefined;
    let mainAgentEvents: IDisposable | undefined;
    let resumedAgents: Readonly<Record<string, ResumedAgentSeed>> | undefined;
    const metadataReady = handle.accessor
      .get(ISessionMetadata)
      .read()
      .then((meta) => {
        resumedAgents = resumedAgentSeeds(meta.agents ?? {});
      })
      .catch(() => undefined);

    const readEnv = (): RatingEnvironment => ({
      ...readEnvironment(sessionId, mainAgent, surveyBaseline?.count),
      telemetryDisabled: this.options.telemetryDisabled(),
      ratingDisabled: this.settings.get('disableFeedbackSurvey') === true,
      resumedAgents,
    });

    const surveyMount = mountSessionRating({
      environment: readEnv,
      config: this.config,
      cooldown: this.stateStore,
      ledger: this.ledger,
      track: (event, properties) => {
        this.track(telemetry, event, properties);
      },
    });

    const npsMount =
      this.npsConfigSource !== undefined &&
      this.npsSubmissionClient !== undefined &&
      this.npsLedger !== undefined
        ? new NpsSessionMount({
            environment: readEnv,
            stateStore: this.stateStore,
            config: this.npsConfigSource,
            submissionStatus: this.npsSubmissionClient,
            accessToken: this.readAccessToken,
            ledger: this.npsLedger,
          })
        : undefined;

    const coordinator = new TailSurveyCoordinator({
      survey: surveyMount,
      nps: npsMount,
      stateStore: this.stateStore,
    });

    const attach = (agent: IAgentScopeHandle): void => {
      mainAgentEvents?.dispose();
      mainAgent = agent;
      try {
        surveyBaseline = readSurveyTurnBaseline(
          agent.accessor.get(IAgentLoopService).restoredJournalRecords(),
        );
      } catch (error) {
        surveyBaseline = undefined;
        this.options.log?.('session rating history unavailable', { error: String(error) });
      }
      const bus = agent.accessor.get(IEventBus);
      const attribution = agent.accessor.get(ISessionRequestAttributionService);
      const subscriptions = [
        onLoopTurnStarted(bus, (view) => {
          if (view.trigger === 'continue') return;
          const started = turnStartFromFacts(view);
          coordinator.observe({ kind: 'turn-started', origin: started.origin });
        }),
        onLoopEvent(bus, 'turn.ended', (event, envelope) => {
          if (event.outcome.type === 'blocked' && event.outcome.at === 'turn.starting') return;
          if (envelope.turn !== undefined && (envelope.turn.startBlocked || !envelope.turn.gatePassed)) {
            return;
          }
          const completed = event.outcome.type === 'done';
          const requestId = completed
            ? attribution.turnSummary(envelope.agentId, event.turnId)?.requestId
            : undefined;
          coordinator.observe({
            kind: 'turn-ended',
            completed,
            turnId: String(event.turnId),
            requestId,
          });
        }),
        bus.subscribe(ToolCallStarted, (event) => {
          coordinator.observe({
            kind: 'tool-call-started',
            toolCallId: event.toolCallId,
            toolName: event.name,
          });
        }),
        bus.subscribe(ToolResultEvent, (event) => {
          coordinator.observe({ kind: 'tool-call-ended', toolCallId: event.toolCallId });
        }),
        bus.subscribe(SubagentSpawned, (event) => {
          coordinator.observe({
            kind: 'subagent-spawned',
            parentToolCallId: event.parentToolCallId === '' ? undefined : event.parentToolCallId,
            swarmIndex: event.swarmIndex,
            model: event.model,
          });
        }),
        bus.subscribe(CompactionCompleted, () => {
          coordinator.observe({ kind: 'compaction-completed' });
        }),
      ];
      mainAgentEvents = {
        dispose: () => {
          for (const subscription of subscriptions) subscription.dispose();
        },
      };
    };
    const existing = agents.handleOf(MAIN_AGENT_ID);
    if (existing !== undefined) attach(existing);
    const disposables: IDisposable[] = [
      agents.onDidCreateScope(({ context, handle: agent }) => {
        if (context.agentId === MAIN_AGENT_ID) attach(agent);
      }),
      agents.onDidClose((context) => {
        if (context.agentId !== MAIN_AGENT_ID) return;
        mainAgentEvents?.dispose();
        mainAgentEvents = undefined;
        mainAgent = undefined;
        surveyBaseline = undefined;
      }),
      { dispose: () => mainAgentEvents?.dispose() },
    ];
    const ready = async () => {
      await metadataReady.catch(() => undefined);
      if (this.sessions.get(sessionId)?.recover !== true) return;
      if (surveyBaseline?.recovery !== undefined) coordinator.recover(surveyBaseline.recovery);
    };
    this.sessions.set(sessionId, { coordinator, disposables, ready, recover: false });
  }

  private unmountSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return;
    this.sessions.delete(sessionId);
    session.coordinator.end();
    for (const disposable of session.disposables) disposable.dispose();
  }

  private track(
    telemetry: ITelemetryService,
    event: SurveyEventName,
    properties: SurveyEventProperties,
  ): void {
    if (this.preview) {
      this.options.log?.('session rating preview event', { event, ...properties });
      return;
    }
    telemetry.track(event, { ...properties });
  }
}

function resumedAgentSeeds(
  agents: Readonly<Record<string, AgentMeta>>,
): Record<string, ResumedAgentSeed> {
  const seeds: Record<string, ResumedAgentSeed> = {};
  for (const [agentId, agent] of Object.entries(agents)) {
    seeds[agentId] = {
      type: agent.type ?? (agentId === MAIN_AGENT_ID ? 'main' : 'sub'),
      profileName: agent.labels?.['profileName'],
      swarmItem: agent.labels?.['swarmItem'] ?? agent.swarmItem,
      sessionInit: agent.labels?.['sessionInit'],
    };
  }
  return seeds;
}

function modelRouteOf(agent: IAgentScopeHandle, alias: string): RatingEnvironment['model'] {
  try {
    const model = agent.accessor.get(IProviderCatalogService).get(alias);
    return { modelId: model.spec.name, baseUrl: model.endpoint.baseUrl };
  } catch {
    return { modelId: undefined, baseUrl: undefined };
  }
}

function readEnvironment(
  sessionId: string,
  agent: IAgentScopeHandle | undefined,
  sessionUserTurns: number | undefined,
): Omit<RatingEnvironment, 'telemetryDisabled' | 'ratingDisabled'> {
  if (agent === undefined) {
    return {
      sessionId,
      currentModel: '',
      model: { modelId: undefined, baseUrl: undefined },
      cumulativeTokens: 0,
      contextTokens: 0,
      permissionMode: '',
      thinkingEffort: '',
      busy: false,
    };
  }
  const context = agentContextOf(agent);
  const profile = agent.accessor.get(IAgentLoopService);
  const alias = profile.getModel();
  const total = agent.accessor.get(ISessionUsageService).status(context).total;
  return {
    sessionId,
    currentModel: alias,
    model: modelRouteOf(agent, alias),
    cumulativeTokens: total === undefined ? 0 : grandTotal(total),
    contextTokens: agent.accessor.get(ISessionTokenCountingService).statusSize(context),
    permissionMode: agent.accessor.get(IAgentPermissionModeService).mode,
    thinkingEffort: profile.getEffectiveThinkingLevel(),
    busy:
      agent.accessor.get(IAgentLoopService).snapshot().state === 'running' ||
      agent.accessor.get(IAgentFullCompactionService).compacting !== null,
    historyUserTurnCount: sessionUserTurns,
  };
}
