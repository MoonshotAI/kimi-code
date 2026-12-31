import { join } from 'node:path';

import type { TurnStartedEvent } from '@moonshot-ai/kimi-code-sdk';
import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
import { ClientConfigClient } from '@moonshot-ai/kimi-code-product/client-configs/node';
import {
  buildNpsSurveyUrl,
  type NpsOffer,
  type RatingOffer,
  type RatingResponse,
} from '@moonshot-ai/kimi-code-product/session-rating';
import {
  CloudNpsConfigSource,
  cloudSurveyPopupConfigFeed,
  memorySharedSurveyStateStore,
  mountSessionRating,
  NpsAppearanceLedger,
  NpsSessionMount,
  NpsSubmissionStatusClient,
  SessionRatingLedger,
  sharedSurveyStateFile,
  TailSurveyCoordinator,
  type NpsConfigSource,
  type RatingConfigFeed,
  type RatingCooldownStore,
  type RatingEnvironment,
  type ResumedAgentSeed,
  type SharedSurveyStateStore,
} from '@moonshot-ai/kimi-code-product/session-rating/node';
import { isTelemetryDisabledByEnv } from '@moonshot-ai/kimi-telemetry';
import { Key, matchesKey, Spacer } from '@moonshot-ai/pi-tui';

import { clientConfigs, clientConfigsBaseUrl } from '#/utils/client-configs';
import { canOpenExternalBrowser, openUrl } from '#/utils/open-url';
import { getCacheDir, getDataDir } from '#/utils/paths';
import { currentKimiRegion } from '#/utils/region';

import { NpsPanelComponent, type NpsPanelView } from '../components/panes/nps-panel';
import { SurveyPanelComponent, type SurveyPanelView } from '../components/panes/survey-panel';
import { CHROME_GUTTER } from '../constant/rendering';
import {
  SURVEY_DIGIT_DEBOUNCE_MS,
  SURVEY_DIGIT_RESPONSES,
  SURVEY_DISMISS_OPTION_INDEX,
  SURVEY_IDLE_EVALUATION_DELAY_MS,
  SURVEY_MIN_OPTIONS_WIDTH,
  SURVEY_MOUNT_PROTECTION_MS,
  SURVEY_OPTION_COUNT,
  SURVEY_ORDERED_LIST_START,
  SURVEY_PENDING_UNDO_WINDOW_MS,
  SURVEY_SINGLE_OPTION_DIGIT,
  SURVEY_THANKS_DURATION_MS,
  surveyMinTotalHeight,
} from '../constant/survey';
import type { TUIState } from '../tui-state';
import { printableChar } from '../utils/printable-key';
import { surveyUiVeto } from '../utils/survey-policy';
import type { BtwPanelController } from './btw-panel';

const NPS_FOOTER_DISMISS_HINT = 'esc: dismiss survey';

type ActiveTailView =
  | { readonly phase: 'closed' }
  | (RatingOffer & { readonly phase: 'open' })
  | (RatingOffer & { readonly phase: 'pending' | 'thanks'; readonly response: RatingResponse })
  | (NpsOffer & { readonly phase: 'open' | 'thanks' });

export interface SurveyHost {
  readonly state: TUIState;
  readonly btwPanelController: BtwPanelController;
  track(
    event: string,
    props?: Record<string, unknown>,
    context?: { readonly sessionId?: string },
  ): void;
}

export interface SurveyControllerDeps {
  readonly configFeed?: RatingConfigFeed;
  readonly cooldown?: RatingCooldownStore | SharedSurveyStateStore;
  readonly npsConfig?: NpsConfigSource;
  readonly npsSubmissionStatus?: NpsSubmissionStatusClient;
  readonly canOpenBrowser?: () => boolean;
  readonly openExternalUrl?: (url: string) => void;
  readonly monotonicNow?: () => number;
  readonly wallNow?: () => number;
  readonly random?: () => number;
  readonly appearanceId?: () => string;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  readonly telemetryDisabled?: () => boolean;
  readonly terminalHeight?: () => number;
  readonly terminalWidth?: () => number;
  readonly accessToken?: () => Promise<string | undefined>;
}

export interface NotifyTurnEndedOptions {
  readonly completed?: boolean;
  readonly turnId?: string;
}

function isSharedSurveyStateStore(
  store: RatingCooldownStore | SharedSurveyStateStore,
): store is SharedSurveyStateStore {
  return 'readState' in store && typeof store.readState === 'function';
}

function adaptCooldownStore(
  store: RatingCooldownStore | SharedSurveyStateStore,
): SharedSurveyStateStore {
  if (isSharedSurveyStateStore(store)) return store;
  const fallback = memorySharedSurveyStateStore();
  return {
    read: () => store.read(),
    write: (value) => {
      store.write(value);
      fallback.write(value);
    },
    readState: () => {
      const current = fallback.readState();
      const persisted = store.read();
      if (persisted === undefined) return current;
      return {
        ...current,
        last_survey_shown_time: Math.max(persisted, current.last_survey_shown_time ?? 0),
      };
    },
    updateState: (mutator) => fallback.updateState(mutator),
    writeSurveyShown: (shownAt) => {
      store.write(shownAt);
      return fallback.writeSurveyShown(shownAt);
    },
    writeNpsShown: (shownAt) => fallback.writeNpsShown(shownAt),
    recordValidUserTurn: () => fallback.recordValidUserTurn(),
    markNpsSubmitted: (activityId) => fallback.markNpsSubmitted(activityId),
    enterNpsCooldown: (activityId, startedAt) => fallback.enterNpsCooldown(activityId, startedAt),
  };
}

function modelRoute(appState: TUIState['appState']): RatingEnvironment['model'] {
  const entry = appState.availableModels[appState.model];
  if (entry === undefined) return { modelId: undefined, baseUrl: undefined };
  return {
    modelId: entry.model,
    baseUrl: entry.baseUrl ?? appState.availableProviders[entry.provider]?.baseUrl,
  };
}

export class SurveyController {
  private coordinator: TailSurveyCoordinator;
  private readonly ledger: SessionRatingLedger;
  private readonly npsLedger: NpsAppearanceLedger | undefined;
  private readonly npsConfigSource: NpsConfigSource | undefined;
  private readonly npsSubmissionClient: NpsSubmissionStatusClient | undefined;
  private ratingView: ActiveTailView = { phase: 'closed' };
  private ratingSessionId = '';
  private phaseTimer: unknown;
  private readonly configFeed: RatingConfigFeed;
  private readonly stateStore: SharedSurveyStateStore;
  private readonly view: SurveyPanelView = { phase: 'open' };
  private readonly npsView: NpsPanelView = {
    phase: 'open',
    fullUrl: '',
    linkText: { zh: '', en: '' },
    subText: { zh: '', en: '' },
  };
  private mountedKind: 'survey' | 'nps' | undefined;
  private openAppearanceId: string | undefined;
  private openedAt = 0;
  private initialUserTurnCount: number | undefined = 0;
  private resumedAgents: Readonly<Record<string, ResumedAgentSeed>> | undefined;
  private lastTypedDigit: string | undefined;
  private openedEditorText: string | undefined;
  private npsKeyStatusChecked = false;
  private evaluationGeneration = 0;
  private idleTimer: unknown;
  private digitTimer: unknown;

  constructor(
    private readonly host: SurveyHost,
    private readonly deps: SurveyControllerDeps = {},
  ) {
    this.configFeed =
      deps.configFeed ?? cloudSurveyPopupConfigFeed(clientConfigs, deps.accessToken);
    this.stateStore =
      deps.cooldown === undefined
        ? sharedSurveyStateFile(getDataDir())
        : adaptCooldownStore(deps.cooldown);
    const telemetryDisabled = () => (this.deps.telemetryDisabled ?? isTelemetryDisabledByEnv)();
    this.ledger = new SessionRatingLedger({
      telemetryDisabled,
      now: () => this.now(),
    });

    if (deps.accessToken !== undefined || deps.npsConfig !== undefined) {
      const resolveNpsBaseUrl = (): string => {
        const envUrl = process.env['KIMI_CODE_BASE_URL']?.trim();
        if (envUrl !== undefined && envUrl.length > 0) return envUrl.replace(/\/+$/, '');
        const providerUrl =
          this.host.state.appState.availableProviders[KIMI_CODE_PROVIDER_NAME]?.baseUrl?.trim();
        if (providerUrl !== undefined && providerUrl.length > 0) {
          return providerUrl.replace(/\/+$/, '');
        }
        return clientConfigsBaseUrl();
      };
      const npsClientConfigs = new ClientConfigClient({
        region: currentKimiRegion,
        baseUrlFor: () => resolveNpsBaseUrl(),
        cacheDir: () => join(getCacheDir(), 'client-configs'),
      });
      const npsConfig = deps.npsConfig ?? new CloudNpsConfigSource(npsClientConfigs);
      const npsStatus =
        deps.npsSubmissionStatus ??
        new NpsSubmissionStatusClient({
          baseUrl: resolveNpsBaseUrl,
          now: () => this.wallNow(),
        });
      this.npsConfigSource = npsConfig;
      this.npsSubmissionClient = npsStatus;
      this.npsLedger = new NpsAppearanceLedger({
        stateStore: this.stateStore,
        config: npsConfig,
        submissionStatus: npsStatus,
        accessToken: deps.accessToken ?? (async () => undefined),
        telemetryDisabled,
        track: (event, properties, context) => {
          if (context.sessionId.length > 0) {
            this.host.track(event, { ...properties }, { sessionId: context.sessionId });
          } else {
            this.host.track(event, { ...properties });
          }
        },
        wallNow: () => this.wallNow(),
      });
    }

    this.coordinator = this.createCoordinator();
  }

  reset(): void {
    this.evaluationGeneration += 1;
    this.clearIdleTimer();
    this.clearDigitTimer();
    this.notifyDisplaced();
    this.coordinator.end();
    this.syncView({ phase: 'closed' });
    this.initialUserTurnCount = 0;
    this.resumedAgents = undefined;
    this.coordinator = this.createCoordinator();
  }

  dispose(): void {
    this.evaluationGeneration += 1;
    this.clearIdleTimer();
    this.clearDigitTimer();
    this.clearPhaseTimer();
    this.coordinator.end();
    this.ledger.clear();
    this.npsLedger?.clear();
    this.npsSubmissionClient?.clear();
    this.syncView({ phase: 'closed' });
  }

  notifyTurnStarted(origin: TurnStartedEvent['origin']): void {
    this.evaluationGeneration += 1;
    this.clearIdleTimer();
    this.notifyDisplaced();
    this.coordinator.observe({ kind: 'turn-started', origin });
  }

  notifyTurnEnded(requestId?: string, options?: NotifyTurnEndedOptions): void {
    const completed = options?.completed !== false;
    this.coordinator.observe({
      kind: 'turn-ended',
      requestId,
      completed,
      turnId: options?.turnId,
    });
    this.clearIdleTimer();
    if (!completed) return;
    const generation = ++this.evaluationGeneration;
    this.idleTimer = this.setT(() => {
      this.idleTimer = undefined;
      void this.runIdleEvaluation(generation);
    }, SURVEY_IDLE_EVALUATION_DELAY_MS);
  }

  notifyToolCallStarted(toolCallId: string, toolName: string): void {
    this.coordinator.observe({ kind: 'tool-call-started', toolCallId, toolName });
  }

  notifyToolCallEnded(toolCallId: string): void {
    this.coordinator.observe({ kind: 'tool-call-ended', toolCallId });
  }

  notifySubagentSpawned(event: {
    readonly parentToolCallId?: string;
    readonly swarmIndex?: number;
    readonly model?: string;
  }): void {
    this.coordinator.observe({
      kind: 'subagent-spawned',
      parentToolCallId: event.parentToolCallId,
      swarmIndex: event.swarmIndex,
      model: event.model,
    });
  }

  seedUserTurnCount(count: number | undefined): void {
    this.initialUserTurnCount = count;
  }

  seedFromResumedAgents(agents: Readonly<Record<string, ResumedAgentSeed>>): void {
    this.resumedAgents = agents;
  }

  notifyCompactionFinished(): void {
    this.coordinator.observe({ kind: 'compaction-completed' });
  }

  notifyInputModeChanged(mode: 'prompt' | 'bash'): void {
    if (mode !== 'bash') return;
    this.notifyDisplaced();
  }

  notifyDisplaced(): void {
    this.act('displace');
  }

  handlePreInput(data: string): boolean {
    const view = this.ratingView;
    if (view.phase === 'closed') return false;

    if (view.survey === 'nps') {
      if (this.inMountProtection()) return false;
      if (!this.host.state.editor.hasAutocompleteActivity() && matchesKey(data, Key.escape)) {
        this.act('dismiss');
        return true;
      }
      if (view.phase === 'open' && !this.npsKeyStatusChecked) {
        this.npsKeyStatusChecked = true;
        void this.checkActiveNpsStatus(view.appearanceId);
      }
      return false;
    }

    if (this.inMountProtection()) {
      const printable = printableChar(data);
      if (SURVEY_SINGLE_OPTION_DIGIT.test(printable)) {
        this.lastTypedDigit = printable;
      }
      return false;
    }
    if (this.host.state.editor.hasAutocompleteActivity()) return false;
    if (matchesKey(data, Key.escape)) {
      switch (view.phase) {
        case 'open':
          if (this.tooNarrow() || this.tooShort()) return false;
          this.act('dismiss');
          return true;
        case 'pending':
          this.act('undo');
          return true;
        case 'thanks':
          this.act('dismiss');
          return true;
      }
    }
    if (this.tooNarrow()) return false;
    if (this.tooShort()) return false;
    if (view.phase !== 'open') return false;
    const editor = this.host.state.editor;
    const empty = editor.getText().length === 0;
    const printable = printableChar(data);
    if (SURVEY_SINGLE_OPTION_DIGIT.test(printable)) {
      this.lastTypedDigit = printable;
      if (!empty) this.clearDigitTimer();
      return false;
    }
    this.lastTypedDigit = undefined;
    if (matchesKey(data, Key.up) || matchesKey(data, Key.down)) {
      if (!empty) this.clearDigitTimer();
      return false;
    }
    if (!empty) {
      this.clearDigitTimer();
      return false;
    }
    if (matchesKey(data, Key.left)) {
      this.moveHover(-1);
      return true;
    }
    if (matchesKey(data, Key.right)) {
      this.moveHover(1);
      return true;
    }
    return false;
  }

  handleEditorChange(text: string): void {
    if (this.ratingView.phase !== 'open' || this.ratingView.survey === 'nps') return;
    const wasTyped = text === this.lastTypedDigit;
    this.lastTypedDigit = undefined;
    if (this.inMountProtection()) {
      if (text.length === 0 || wasTyped) return;
      this.act('displace');
      return;
    }
    if (this.openedEditorText !== undefined) {
      if (text.length > 0 && text !== this.openedEditorText) {
        this.openedEditorText = undefined;
      } else if (text === this.openedEditorText && !wasTyped) {
        this.clearDigitTimer();
        return;
      }
    }
    const bashMode = this.host.state.editor.inputMode === 'bash';
    if (text.length === 0) {
      this.clearDigitTimer();
      return;
    }
    if (!bashMode && SURVEY_SINGLE_OPTION_DIGIT.test(text)) {
      if (!wasTyped) {
        this.act('displace');
        return;
      }
      this.clearDigitTimer();
      this.digitTimer = this.setT(() => {
        this.digitTimer = undefined;
        if (this.tooNarrow() || this.tooShort()) return;
        this.chooseDigit(text);
      }, SURVEY_DIGIT_DEBOUNCE_MS);
      return;
    }
    this.act('displace');
  }

  handleSubmit(text: string): boolean {
    if (this.ratingView.phase === 'closed') return false;
    if (this.ratingView.survey === 'nps') {
      if (text.trim().length > 0 || this.host.state.editor.inputMode === 'bash') {
        this.act('displace');
      }
      return false;
    }
    if (this.ratingView.phase !== 'open') return false;
    if (this.inMountProtection()) return false;
    if (this.tooNarrow()) return false;
    if (this.tooShort()) return false;
    if (this.host.state.editor.inputMode === 'bash') {
      this.act('displace');
      return false;
    }
    if (SURVEY_SINGLE_OPTION_DIGIT.test(text) && text !== this.openedEditorText) {
      this.chooseDigit(text);
      return true;
    }
    if (text.trim().length === 0 && this.view.hoverIndex !== undefined) {
      this.chooseHovered();
      return true;
    }
    if (text.trim().length > 0) {
      this.act('displace');
    }
    return false;
  }

  private async runIdleEvaluation(generation: number): Promise<void> {
    if (this.ratingView.phase !== 'closed') return;
    const allowNps = this.npsLedger !== undefined && this.npsAllowed();
    const allowSurvey = surveyUiVeto(this.uiVetoInput()) === undefined;
    if (!allowNps && !allowSurvey) return;

    if (!allowNps) {
      const offer = this.coordinator.evaluateSurveySync();
      if (offer === undefined || generation !== this.evaluationGeneration) return;
      this.presentOffer(offer);
      return;
    }

    const offer = await this.coordinator.evaluate({ allowNps, allowSurvey });
    if (
      offer === undefined ||
      generation !== this.evaluationGeneration ||
      this.ratingView.phase !== 'closed'
    ) {
      return;
    }
    const stillAllowed =
      offer.survey === 'nps'
        ? this.npsAllowed()
        : surveyUiVeto(this.uiVetoInput()) === undefined;
    if (!stillAllowed) return;
    this.presentOffer(offer);
  }

  private presentOffer(offer: RatingOffer | NpsOffer): void {
    this.ratingSessionId = this.host.state.appState.sessionId ?? '';
    if (offer.survey === 'nps') {
      this.npsKeyStatusChecked = false;
      this.syncView({ phase: 'open', ...offer });
      this.npsLedger?.report(this.ratingSessionId, {
        type: 'nps_shown',
        appearanceId: offer.appearanceId,
      });
      return;
    }
    this.syncView({ phase: 'open', ...offer });
    this.ledger.report(this.ratingSessionId, { type: 'shown', appearanceId: offer.appearanceId });
  }

  private openNpsSurveyUrl(): void {
    const view = this.ratingView;
    if (view.phase !== 'open' || view.survey !== 'nps' || this.inMountProtection()) return;
    const targetUrl = buildNpsSurveyUrl(view.surveyUrl, {
      source: 'cli_bar',
      sessionId: this.ratingSessionId,
      turnId: view.turnId,
    });
    if (targetUrl === undefined) return;
    (this.deps.openExternalUrl ?? ((url: string) => openUrl(url)))(targetUrl);
    this.npsLedger?.report(this.ratingSessionId, {
      type: 'nps_clicked',
      appearanceId: view.appearanceId,
    });
  }

  private async checkActiveNpsStatus(appearanceId: string): Promise<void> {
    if (this.npsLedger === undefined) return;
    const result = await this.npsLedger
      .checkStatus(this.ratingSessionId, appearanceId)
      .catch(() => undefined);
    const current = this.ratingView;
    if (
      result === undefined ||
      current.phase !== 'open' ||
      current.survey !== 'nps' ||
      current.appearanceId !== appearanceId
    ) {
      return;
    }
    if (result.status === 'submitted') {
      this.syncView({ ...current, phase: 'thanks' });
    } else if (result.status === 'withdrawn') {
      this.syncView({ phase: 'closed' });
    }
  }

  private createCoordinator(): TailSurveyCoordinator {
    const survey = mountSessionRating({
      environment: () => this.environment(),
      config: this.configFeed,
      cooldown: this.stateStore,
      ledger: this.ledger,
      track: (event, properties, context) => {
        if (context.sessionId.length > 0) {
          this.host.track(event, { ...properties }, { sessionId: context.sessionId });
        } else {
          this.host.track(event, { ...properties });
        }
      },
      now: this.deps.monotonicNow,
      wallNow: this.deps.wallNow,
      random: this.deps.random,
      appearanceId: this.deps.appearanceId,
    });

    const nps =
      this.npsConfigSource !== undefined &&
      this.npsSubmissionClient !== undefined &&
      this.npsLedger !== undefined
        ? new NpsSessionMount({
            environment: () => this.environment(),
            stateStore: this.stateStore,
            config: this.npsConfigSource,
            submissionStatus: this.npsSubmissionClient,
            accessToken: this.deps.accessToken ?? (async () => undefined),
            ledger: this.npsLedger,
            now: this.deps.monotonicNow,
            wallNow: this.deps.wallNow,
            appearanceId: this.deps.appearanceId,
          })
        : undefined;

    return new TailSurveyCoordinator({
      survey,
      nps,
      stateStore: this.stateStore,
      wallNow: this.deps.wallNow,
    });
  }

  private environment(): RatingEnvironment {
    const { appState } = this.host.state;
    return {
      sessionId: appState.sessionId ?? '',
      currentModel: appState.model,
      model: modelRoute(appState),
      cumulativeTokens: appState.cumulativeTokens,
      contextTokens: appState.contextTokens,
      permissionMode: appState.permissionMode,
      thinkingEffort: appState.thinkingEffort,
      busy: appState.streamingPhase !== 'idle' || appState.isCompacting,
      telemetryDisabled: (this.deps.telemetryDisabled ?? isTelemetryDisabledByEnv)(),
      ratingDisabled: appState.disableFeedbackSurvey === true,
      historyUserTurnCount: this.initialUserTurnCount,
      resumedAgents: this.resumedAgents,
    };
  }

  private npsAllowed(): boolean {
    if (this.promptActive()) return false;
    if (this.host.state.externalEditorRunning) return false;
    if (this.host.state.editor.inputMode === 'bash') return false;
    return (this.deps.canOpenBrowser ?? canOpenExternalBrowser)();
  }

  private uiVetoInput(): Parameters<typeof surveyUiVeto>[0] {
    const terminalWidth = this.terminalWidth();
    return {
      lastUserMessageStartsOrderedList: this.lastUserMessageStartsOrderedList(),
      promptActive: this.promptActive(),
      editorBashActive: this.host.state.editor.inputMode === 'bash',
      editorAutocompleteActive: this.host.state.editor.hasAutocompleteActivity(),
      externalEditorActive: this.host.state.externalEditorRunning,
      terminalWidth,
      terminalHeight: (this.deps.terminalHeight ?? (() => process.stdout.rows))(),
    };
  }

  private promptActive(): boolean {
    const { state } = this.host;
    return (
      state.editorReplacementMounted ||
      state.activeDialog !== null ||
      state.livePane.pendingApproval !== null ||
      state.livePane.pendingQuestion !== null ||
      state.tasksBrowser !== undefined ||
      this.host.btwPanelController.isActive()
    );
  }

  private lastUserMessageStartsOrderedList(): boolean {
    const entries = this.host.state.transcriptEntries;
    for (let index = entries.length - 1; index >= 0; index--) {
      const entry = entries[index]!;
      if (entry.kind !== 'user' || entry.bullet === '') continue;
      return SURVEY_ORDERED_LIST_START.test(entry.content);
    }
    return false;
  }

  private act(type: 'undo' | 'dismiss' | 'displace'): void {
    this.clearDigitTimer();
    const view = this.ratingView;
    if (view.phase === 'closed') return;
    if (view.survey === 'nps') {
      if (type === 'undo') return;
      this.clearPhaseTimer();
      this.syncView({ phase: 'closed' });
      if (view.phase === 'open') {
        this.npsLedger?.report(this.ratingSessionId, {
          type: type === 'dismiss' ? 'nps_dismiss' : 'nps_abandon',
          appearanceId: view.appearanceId,
        });
      }
      return;
    }
    if (type === 'undo') {
      if (view.phase !== 'pending') return;
      this.clearPhaseTimer();
      this.syncView({ phase: 'open', appearanceId: view.appearanceId, survey: view.survey });
      return;
    }
    if (type === 'dismiss' && view.phase === 'pending') return;
    this.clearPhaseTimer();
    this.syncView({ phase: 'closed' });
    if (view.phase === 'pending') {
      this.ledger.report(this.ratingSessionId, {
        type: 'respond',
        appearanceId: view.appearanceId,
        response: view.response,
      });
    } else if (view.phase === 'open') {
      this.ledger.report(
        this.ratingSessionId,
        type === 'dismiss'
          ? { type: 'respond', appearanceId: view.appearanceId, response: 'dismissed' }
          : { type: 'abandon', appearanceId: view.appearanceId },
      );
    }
  }

  private select(response: RatingResponse): void {
    this.clearDigitTimer();
    const view = this.ratingView;
    if (view.phase !== 'open' || view.survey === 'nps') return;
    this.syncView({ ...view, phase: 'pending', response });
    this.phaseTimer = this.setT(() => {
      this.phaseTimer = undefined;
      this.syncView({ ...view, phase: 'thanks', response });
      this.ledger.report(this.ratingSessionId, {
        type: 'respond',
        appearanceId: view.appearanceId,
        response,
      });
      this.phaseTimer = this.setT(() => {
        this.phaseTimer = undefined;
        this.syncView({ phase: 'closed' });
      }, SURVEY_THANKS_DURATION_MS);
    }, SURVEY_PENDING_UNDO_WINDOW_MS);
  }

  private clearPhaseTimer(): void {
    if (this.phaseTimer === undefined) return;
    this.clearT(this.phaseTimer);
    this.phaseTimer = undefined;
  }

  private syncView(view: ActiveTailView): void {
    this.ratingView = view;
    if (view.phase === 'closed') {
      this.view.hoverIndex = undefined;
      this.syncFooterHint(null);
      this.applyClose();
      return;
    }
    if (view.phase === 'open' && view.appearanceId !== this.openAppearanceId) {
      this.openAppearanceId = view.appearanceId;
      this.openedAt = this.now();
      this.openedEditorText = this.host.state.editor.getText();
    }
    if (view.survey === 'nps') {
      this.npsView.phase = view.phase;
      this.npsView.linkText = view.linkText;
      this.npsView.subText = view.subText;
      this.npsView.fullUrl =
        buildNpsSurveyUrl(view.surveyUrl, {
          source: 'cli_bar',
          sessionId: this.ratingSessionId,
          turnId: view.turnId,
        }) ?? view.surveyUrl;
      this.syncFooterHint(view.phase === 'open' ? NPS_FOOTER_DISMISS_HINT : null);
      this.mountNpsPanel();
      this.host.state.ui.requestRender();
      return;
    }
    this.syncFooterHint(null);
    this.view.phase = view.phase;
    this.view.response = view.phase === 'open' ? undefined : view.response;
    if (view.phase !== 'open') this.view.hoverIndex = undefined;
    this.mountSurveyPanel();
    this.host.state.ui.requestRender();
  }

  private syncFooterHint(hint: string | null): void {
    this.host.state.footer?.setSurveyDismissHint(hint);
  }

  private applyClose(): void {
    if (this.mountedKind === undefined) return;
    this.mountedKind = undefined;
    this.lastTypedDigit = undefined;
    this.openedEditorText = undefined;
    this.npsKeyStatusChecked = false;
    this.host.state.surveyContainer.clear();
    this.host.state.ui.requestRender();
  }

  private mountSurveyPanel(): void {
    if (this.mountedKind === 'survey') return;
    this.mountedKind = 'survey';
    const container = this.host.state.surveyContainer;
    container.clear();
    container.addChild(new Spacer(1));
    container.addChild(
      new SurveyPanelComponent(this.view, {
        choose: (index) => {
          this.chooseOption(index);
        },
        undo: () => {
          this.act('undo');
        },
      }),
    );
  }

  private mountNpsPanel(): void {
    if (this.mountedKind === 'nps') return;
    this.mountedKind = 'nps';
    const container = this.host.state.surveyContainer;
    container.clear();
    container.addChild(new Spacer(1));
    container.addChild(
      new NpsPanelComponent(this.npsView, {
        openLink: () => {
          this.openNpsSurveyUrl();
        },
        dismiss: () => {
          if (this.inMountProtection()) return;
          this.act('dismiss');
        },
      }),
    );
  }

  private chooseOption(index: number): void {
    if (this.ratingView.phase !== 'open' || this.ratingView.survey === 'nps') return;
    if (this.inMountProtection() || this.tooNarrow() || this.tooShort()) return;
    if (index === SURVEY_DISMISS_OPTION_INDEX) {
      this.act('dismiss');
      return;
    }
    const response = SURVEY_DIGIT_RESPONSES[String(index + 1)];
    if (response !== undefined) this.select(response);
  }

  private chooseDigit(digit: string): void {
    const response = SURVEY_DIGIT_RESPONSES[digit];
    if (response === undefined) {
      this.act('dismiss');
    } else {
      this.select(response);
    }
    this.host.state.editor.setText('');
  }

  private chooseHovered(): void {
    const hoverIndex = this.view.hoverIndex;
    if (hoverIndex === undefined) return;
    if (hoverIndex === SURVEY_DISMISS_OPTION_INDEX) {
      this.act('dismiss');
      return;
    }
    const response = SURVEY_DIGIT_RESPONSES[String(hoverIndex + 1)];
    if (response === undefined) return;
    this.select(response);
  }

  private moveHover(delta: number): void {
    const current = this.view.hoverIndex;
    this.view.hoverIndex =
      current === undefined
        ? (delta > 0 ? 0 : SURVEY_OPTION_COUNT - 1)
        : (current + delta + SURVEY_OPTION_COUNT) % SURVEY_OPTION_COUNT;
    this.host.state.ui.requestRender();
  }

  private terminalWidth(): number {
    return (this.deps.terminalWidth ?? (() => process.stdout.columns))() - 2 * CHROME_GUTTER;
  }

  private tooNarrow(): boolean {
    return this.terminalWidth() < SURVEY_MIN_OPTIONS_WIDTH;
  }

  private tooShort(): boolean {
    return (
      (this.deps.terminalHeight ?? (() => process.stdout.rows))() <
      surveyMinTotalHeight(this.terminalWidth())
    );
  }

  private inMountProtection(): boolean {
    return this.now() - this.openedAt < SURVEY_MOUNT_PROTECTION_MS;
  }

  private now(): number {
    return (this.deps.monotonicNow ?? (() => performance.now()))();
  }

  private wallNow(): number {
    return (this.deps.wallNow ?? Date.now)();
  }

  private setT(fn: () => void, ms: number): unknown {
    return (
      this.deps.setTimer ?? ((callback: () => void, delay: number) => setTimeout(callback, delay))
    )(fn, ms);
  }

  private clearT(handle: unknown): void {
    (
      this.deps.clearTimer ??
      ((value: unknown) => {
        clearTimeout(value as Parameters<typeof clearTimeout>[0]);
      })
    )(handle);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer === undefined) return;
    this.clearT(this.idleTimer);
    this.idleTimer = undefined;
  }

  private clearDigitTimer(): void {
    if (this.digitTimer === undefined) return;
    this.clearT(this.digitTimer);
    this.digitTimer = undefined;
  }
}
