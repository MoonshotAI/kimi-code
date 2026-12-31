import {
  isKimiError,
  type ContentPart as SdkContentPart,
  type Event,
  type PromptInput,
  type Session,
  type SessionSummary,
} from "@moonshot-ai/kimi-code-sdk";

import type { ContentPart as LegacyContentPart, ApprovalResponse, ApprovalResponseDetail } from "../../shared/legacy-sdk";
import { Events } from "../../shared/bridge";
import {
  describeCaughtRuntimeError,
  formatBusinessMembershipRevokedMessage,
  isBusinessMembershipRevoked,
} from "../../shared/errors";
import type { ErrorPhase, UIStreamEvent } from "../../shared/types";
import {
  adaptSdkEvent,
  createEventAdapterState,
  turnOutcomeEvent,
  type EventAdapterState,
  type TurnOutcomeEvent,
  type TurnTerminalMetadata,
} from "./event-adapter";
import {
  corePermissionForLegacyApproval,
  legacyApprovalMetadata,
  type LegacyApprovalFlags,
} from "./legacy-approval";
import { ReverseRpcController } from "./reverse-rpc";

export type RuntimeBroadcast = (event: string, data: unknown, webviewId?: string) => void;

export interface SessionRuntimeOptions {
  readonly session: Session;
  readonly legacyApproval: LegacyApprovalFlags;
  readonly broadcast: RuntimeBroadcast;
  readonly captureBaseline: (
    session: Pick<SessionSummary, "id" | "workDir" | "metadata">,
    filePath: string,
    webviewIds: readonly string[],
  ) => void;
  readonly log: (message: string, error?: unknown) => void;
  readonly onBusinessMembershipRevoked?: (session: Session) => void;
  readonly getBusinessWorkspaceName?: () => string | undefined;
}

interface ActivePrompt {
  readonly input: LegacyContentPart[] | string;
  readonly completion: Promise<PromptResult>;
  started: boolean;
  settled: boolean;
  terminated: boolean;
  turnId?: number;
  resolve: (result: PromptResult) => void;
}

type StalledTurn =
  | { readonly kind: "prompted"; readonly prompt: ActivePrompt }
  | { readonly kind: "unprompted"; readonly turnId: number };

const ALREADY_GENERATING_MESSAGE = "A response is already being generated for this session.";
const STALLED_TURN_IDLE_TIMEOUT_MS = 300_000;
const STALLED_TURN_CANCEL_TIMEOUT_MS = 5_000;

export interface PromptResult {
  readonly status: "finished" | "cancelled" | "failed";
}

interface SuppressedError {
  readonly code: string;
  readonly message: string;
}

interface PendingHostCompaction {
  readonly actionId: number;
  readonly resolve: (result: "completed" | "cancelled") => void;
  readonly reject: (error: unknown) => void;
}

export class SessionRuntime {
  readonly session: Session;

  private readonly broadcast: RuntimeBroadcast;
  private readonly captureBaseline: SessionRuntimeOptions["captureBaseline"];
  private readonly log: SessionRuntimeOptions["log"];
  private readonly onBusinessMembershipRevoked: SessionRuntimeOptions["onBusinessMembershipRevoked"];
  private readonly getBusinessWorkspaceName: SessionRuntimeOptions["getBusinessWorkspaceName"];
  private readonly webviewIds = new Set<string>();
  private readonly reverseRpc: ReverseRpcController;
  private readonly unsubscribe: () => void;
  private adapterState: EventAdapterState = createEventAdapterState();
  private activePrompt: ActivePrompt | undefined;
  private unpromptedTurnId: number | undefined;
  private readonly endedMainTurnIds = new Set<number>();
  private readonly backgroundAgentIds = new Set<string>();
  private readonly mainTurnEndedWaiters = new Set<() => void>();
  private lastTurnProgressAt = Date.now();
  private reclaimingTurn = false;
  private cancellationEpoch = 0;
  private hostActionActive = false;
  private hostActionSequence = 0;
  private activeHostActionId: number | undefined;
  private readonly cancelledHostActions = new Set<number>();
  private pendingHostCompaction: PendingHostCompaction | undefined;
  private readonly activeWorkSettledWaiters = new Set<() => void>();
  private readonly idleWaiters = new Set<() => void>();
  private exclusiveActionActive = false;
  private readonly terminalKeys = new Set<string>();
  private suppressedError: SuppressedError | undefined;
  private legacyApproval: LegacyApprovalFlags;
  private closed = false;

  constructor(options: SessionRuntimeOptions) {
    this.session = options.session;
    this.broadcast = options.broadcast;
    this.captureBaseline = options.captureBaseline;
    this.log = options.log;
    this.onBusinessMembershipRevoked = options.onBusinessMembershipRevoked;
    this.getBusinessWorkspaceName = options.getBusinessWorkspaceName;
    this.legacyApproval = options.legacyApproval;
    this.reverseRpc = new ReverseRpcController((event) => this.emitStreamEvent(event));

    this.session.setApprovalHandler((request) => this.reverseRpc.requestApproval(request));
    this.session.setQuestionHandler((request) => this.reverseRpc.requestQuestion(request));
    this.unsubscribe = this.session.onEvent((event) => this.onSdkEvent(event));
  }

  get id(): string {
    return this.session.id;
  }

  get summary(): SessionSummary | undefined {
    return this.session.summary;
  }

  get subscribers(): readonly string[] {
    return [...this.webviewIds];
  }

  get isBusy(): boolean {
    return this.hasActiveWork || this.exclusiveActionActive || this.reclaimingTurn;
  }

  whenIdle(): Promise<void> {
    if (!this.isBusy) return Promise.resolve();
    return new Promise((resolve) => {
      this.idleWaiters.add(resolve);
    });
  }

  get legacyApprovalFlags(): LegacyApprovalFlags {
    return this.legacyApproval;
  }

  async toggleLegacyApproval(kind: keyof LegacyApprovalFlags): Promise<LegacyApprovalFlags> {
    const next = { ...this.legacyApproval, [kind]: !this.legacyApproval[kind] };
    await this.applyLegacyApproval(next);
    return next;
  }

  async setLegacyYoloMode(enabled: boolean): Promise<void> {
    if (this.legacyApproval.yolo === enabled) return;
    await this.applyLegacyApproval({ ...this.legacyApproval, yolo: enabled });
  }

  subscribe(webviewId: string): void {
    this.ensureOpen();
    this.webviewIds.add(webviewId);
  }

  async announceStatus(webviewId: string): Promise<void> {
    this.ensureOpen();
    const status = await this.session.getStatus();
    if (this.closed || !this.webviewIds.has(webviewId)) return;
    this.broadcast(
      Events.StreamEvent,
      {
        type: "StatusUpdate",
        payload: {
          model: status.model,
          thinking_effort: status.thinkingEffort,
          plan_mode: status.planMode,
          context_usage: status.contextUsage,
        },
        _sessionId: this.id,
      },
      webviewId,
    );
  }

  unsubscribeView(webviewId: string): void {
    this.webviewIds.delete(webviewId);
  }

  async prompt(input: string | LegacyContentPart[]): Promise<PromptResult> {
    return this.runTurnAction(input, () => this.session.prompt(toSdkPromptInput(input)));
  }

  async runTurnAction(
    input: string | LegacyContentPart[],
    action: () => Promise<void>,
  ): Promise<PromptResult> {
    this.ensureOpen();
    const stalled = this.stalledTurn();
    if (stalled !== undefined) {
      const reclaimed = await this.reclaimStalledTurn(stalled);
      if (reclaimed !== undefined) return reclaimed;
    }
    const occupied = this.activePrompt !== undefined || this.hostActionActive || this.reclaimingTurn;
    if (occupied || this.exclusiveActionActive) {
      this.emitError(
        new Error(ALREADY_GENERATING_MESSAGE),
        "runtime",
        { terminal: occupied ? false : undefined },
      );
      return { status: "failed" };
    }
    if (this.unpromptedTurnId !== undefined) this.emitTurnContinue();

    let resolveCompletion!: (result: PromptResult) => void;
    const completion = new Promise<PromptResult>((resolve) => {
      resolveCompletion = resolve;
    });
    const active: ActivePrompt = {
      input,
      completion,
      started: false,
      settled: false,
      terminated: false,
      resolve: resolveCompletion,
    };
    this.activePrompt = active;
    this.lastTurnProgressAt = Date.now();

    try {
      void action().catch((error: unknown) => this.failSubmission(active, error));
    } catch (error) {
      this.failSubmission(active, error);
    }

    return completion;
  }

  beginHostAction(input: string | LegacyContentPart[], forkable = false): number {
    this.ensureOpen();
    if (this.isBusy) {
      throw new Error(ALREADY_GENERATING_MESSAGE);
    }
    const actionId = ++this.hostActionSequence;
    this.hostActionActive = true;
    this.activeHostActionId = actionId;
    this.emitStreamEvent({
      type: "TurnBegin",
      payload: { user_input: input, forkable },
      _sessionId: this.id,
    });
    this.emitStreamEvent({
      type: "StepBegin",
      payload: { n: 1 },
      _sessionId: this.id,
    });
    return actionId;
  }

  emitHostText(text: string, actionId = this.activeHostActionId): void {
    if (!this.hostActionActive || actionId !== this.activeHostActionId || text.length === 0) return;
    this.emitStreamEvent({
      type: "ContentPart",
      payload: { type: "text", text },
      _sessionId: this.id,
    });
  }

  announceSessionStart(model?: string): void {
    this.emitStreamEvent({
      type: "session_start",
      sessionId: this.id,
      ...(model === undefined ? {} : { model }),
      _sessionId: this.id,
    });
  }

  completeHostAction(
    status: "finished" | "cancelled" = "finished",
    actionId = this.activeHostActionId,
  ): void {
    if (!this.hostActionActive || actionId !== this.activeHostActionId) return;
    this.hostActionActive = false;
    this.activeHostActionId = undefined;
    this.emitStreamEvent({
      type: "stream_complete",
      result: { status },
      _sessionId: this.id,
    });
    this.notifyActiveWorkSettled();
  }

  failHostAction(actionId: number): void {
    if (!this.hostActionActive || actionId !== this.activeHostActionId) return;
    this.hostActionActive = false;
    this.activeHostActionId = undefined;
    this.notifyActiveWorkSettled();
  }

  wasHostActionCancelled(actionId: number): boolean {
    return this.cancelledHostActions.has(actionId);
  }

  releaseHostAction(actionId: number): void {
    this.cancelledHostActions.delete(actionId);
  }

  async compactHostAction(actionId: number, instruction?: string): Promise<void> {
    if (!this.hostActionActive || actionId !== this.activeHostActionId) {
      throw new Error("The host action is no longer active.");
    }
    if (this.pendingHostCompaction !== undefined) {
      throw new Error("A context compaction is already running.");
    }

    let resolveCompletion!: (result: "completed" | "cancelled") => void;
    let rejectCompletion!: (error: unknown) => void;
    const completion = new Promise<"completed" | "cancelled">((resolve, reject) => {
      resolveCompletion = resolve;
      rejectCompletion = reject;
    });
    this.pendingHostCompaction = {
      actionId,
      resolve: resolveCompletion,
      reject: rejectCompletion,
    };

    try {
      await this.session.compact(instruction === undefined ? {} : { instruction });
    } catch (error) {
      if (this.pendingHostCompaction?.actionId === actionId) {
        this.pendingHostCompaction = undefined;
        rejectCompletion(error);
      }
    }

    const result = await completion;
    if (result === "cancelled") {
      throw new Error("Context compaction was cancelled.");
    }
  }

  async cancel(): Promise<void> {
    if (this.closed) return;
    this.cancellationEpoch += 1;
    this.reverseRpc.cancelAll("Turn cancelled");
    const cancellingHostAction = this.hostActionActive;
    const hostActionId = this.activeHostActionId;
    if (cancellingHostAction && hostActionId !== undefined) {
      this.cancelledHostActions.add(hostActionId);
      this.completeHostAction("cancelled", hostActionId);
    }
    const results = await Promise.allSettled([
      this.session.cancel(),
      ...(cancellingHostAction ? [this.session.cancelCompaction()] : []),
    ]);
    const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failure !== undefined) throw failure.reason;
  }

  async runExclusiveAfterCancelling<T>(action: () => Promise<T>): Promise<T> {
    this.ensureOpen();
    if (this.exclusiveActionActive) {
      throw new Error("Another session operation is already in progress.");
    }

    this.exclusiveActionActive = true;
    try {
      const settled = this.waitForActiveWorkToSettle();
      await this.cancel();
      await settled;
      this.ensureOpen();
      return await action();
    } finally {
      this.exclusiveActionActive = false;
      this.notifyActiveWorkSettled();
    }
  }

  async steer(input: string | LegacyContentPart[]): Promise<void> {
    this.ensureOpen();
    await this.session.steer(toSdkPromptInput(input));
    this.emitStreamEvent({
      type: "SteerInput",
      payload: { user_input: input },
      _sessionId: this.id,
    });
  }

  respondApproval(id: string, response: ApprovalResponse, detail?: ApprovalResponseDetail): boolean {
    return this.reverseRpc.respondApproval(id, response, detail);
  }

  respondQuestion(id: string, answers: Record<string, string>): boolean {
    return this.reverseRpc.respondQuestion(id, answers);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.pendingHostCompaction?.reject(new Error("Session closed during context compaction."));
    this.pendingHostCompaction = undefined;
    this.reverseRpc.cancelAll("Session closed");
    this.unsubscribe();
    this.session.setApprovalHandler(undefined);
    this.session.setQuestionHandler(undefined);
    if (this.hasActiveWork) {
      try {
        await this.session.cancel();
      } catch (error) {
        this.log("Failed to cancel the active turn while closing a session", error);
      }
      if (this.activePrompt !== undefined) this.settlePrompt({ status: "cancelled" });
      this.unpromptedTurnId = undefined;
      this.settleTurnEndWaiters();
      this.hostActionActive = false;
      this.activeHostActionId = undefined;
      this.notifyActiveWorkSettled();
    }
    this.cancelledHostActions.clear();
    await this.session.close();
    this.webviewIds.clear();
  }

  private async applyLegacyApproval(flags: LegacyApprovalFlags): Promise<void> {
    this.ensureOpen();
    const permission = corePermissionForLegacyApproval(flags);
    const status = await this.session.getStatus();
    const permissionChanged = status.permission !== permission;
    if (permissionChanged) await this.session.setPermission(permission);
    try {
      await this.session.updateMetadata(legacyApprovalMetadata(flags));
    } catch (error) {
      if (permissionChanged) {
        await this.session.setPermission(status.permission).catch((rollbackError: unknown) => {
          this.log("Failed to restore session permission after a metadata error", rollbackError);
        });
      }
      throw error;
    }
    this.legacyApproval = flags;
  }

  private onSdkEvent(event: Event): void {
    if (this.closed) return;
    this.trackBackgroundAgents(event);
    if (this.isStaleMainEvent(event)) return;
    if (this.isTurnProgressEvent(event)) this.lastTurnProgressAt = Date.now();

    if (event.type === "compaction.completed" || event.type === "compaction.cancelled") {
      const pending = this.pendingHostCompaction;
      if (pending !== undefined) {
        this.pendingHostCompaction = undefined;
        pending.resolve(event.type === "compaction.completed" ? "completed" : "cancelled");
      }
    }

    if (event.type === "turn.started" && event.agentId === "main") {
      if (this.activePrompt === undefined) {
        this.unpromptedTurnId = event.turnId;
        this.emitTurnContinue();
      } else if (!this.activePrompt.started) {
        this.activePrompt.started = true;
        this.activePrompt.turnId = event.turnId;
      }
    }

    if (event.type === "tool.call.started") {
      this.captureFileBaseline(event);
    }

    if (event.type === "turn.step.retrying") {
      this.log(
        `Provider retry ${event.nextAttempt}/${event.maxAttempts} in ${event.delayMs}ms`,
        new Error(event.errorMessage),
      );
    }

    let revokedMessage: string | undefined;
    if (event.type === "error") {
      const providerCode = event.details?.["providerErrorCode"];
      if (isBusinessMembershipRevoked(providerCode, event.message)) {
        revokedMessage = this.notifyBusinessMembershipRevoked();
      }
      if (this.consumeSuppressedError(event.code, event.message)) {
        return;
      }
    }

    const pendingInput = this.activePrompt?.input;
    const turnRunning = this.activePrompt?.started === true || this.unpromptedTurnId !== undefined;
    const awaitingTurn = this.activePrompt !== undefined && !turnRunning;
    const adapted = adaptSdkEvent(this.adapterState, event, {
      pendingInput,
      errorPhase: awaitingTurn ? "preflight" : "runtime",
    });
    this.adapterState = adapted.state;

    if (adapted.terminal !== undefined) {
      this.emitTerminal(adapted.terminal);
      return;
    }

    if (adapted.event !== undefined) {
      const adaptedEvent =
        adapted.event.type === "error" && revokedMessage !== undefined
          ? { ...adapted.event, message: revokedMessage }
          : adapted.event;
      const wireEvent =
        adaptedEvent.type === "error" && turnRunning
          ? { ...adaptedEvent, terminal: false as const }
          : adaptedEvent;
      this.emitStreamEvent(wireEvent);
      if (adaptedEvent.type === "error" && awaitingTurn) {
        this.settlePrompt({ status: "failed" });
      }
    }
  }

  private stalledTurn(): StalledTurn | undefined {
    if (
      this.reclaimingTurn ||
      this.hostActionActive ||
      this.exclusiveActionActive ||
      this.reverseRpc.hasPendingInteractions ||
      Date.now() - this.lastTurnProgressAt <= STALLED_TURN_IDLE_TIMEOUT_MS
    ) {
      return undefined;
    }
    if (this.activePrompt?.started === true) return { kind: "prompted", prompt: this.activePrompt };
    if (this.unpromptedTurnId !== undefined) return { kind: "unprompted", turnId: this.unpromptedTurnId };
    return undefined;
  }

  private async reclaimStalledTurn(stalled: StalledTurn): Promise<PromptResult | undefined> {
    this.reclaimingTurn = true;
    const epoch = this.cancellationEpoch;
    try {
      this.log("Cancelling a stalled turn with no recent turn progress before accepting a new prompt");
      const cancelled = await withTimeout(
        this.session.cancel().catch((error: unknown) => {
          this.log("Failed to cancel the stalled turn", error);
        }),
        STALLED_TURN_CANCEL_TIMEOUT_MS,
      );
      const ended =
        cancelled &&
        (await withTimeout(
          stalled.kind === "prompted"
            ? stalled.prompt.completion.then(() => undefined)
            : this.waitForTurnEnd(stalled.turnId),
          STALLED_TURN_CANCEL_TIMEOUT_MS,
        ));
      const terminated =
        ended &&
        (stalled.kind === "prompted" ? stalled.prompt.terminated : this.endedMainTurnIds.has(stalled.turnId));
      if (this.closed || this.cancellationEpoch !== epoch || this.exclusiveActionActive) {
        return { status: "cancelled" };
      }
      if (!terminated) {
        this.emitError(
          new Error("The stalled turn did not stop; the new message was not sent."),
          "runtime",
          { terminal: this.hasActiveWork ? false : undefined },
        );
        return { status: "failed" };
      }
      return undefined;
    } finally {
      this.reclaimingTurn = false;
    }
  }

  private captureFileBaseline(event: Extract<Event, { type: "tool.call.started" }>): void {
    if (event.name !== "Write" && event.name !== "Edit") return;
    if (!isRecord(event.args)) return;
    const filePath = event.args["path"];
    if (typeof filePath !== "string" || filePath.length === 0) return;

    const summary = this.session.summary;
    this.captureBaseline(
      {
        id: this.session.id,
        workDir: this.session.workDir,
        metadata: summary?.metadata,
      },
      filePath,
      this.subscribers,
    );
  }

  private emitTerminal(terminal: TurnTerminalMetadata): void {
    if (this.terminalKeys.has(terminal.key)) return;
    const active = this.activePrompt;
    if (active?.started === true && active.turnId !== undefined && active.turnId !== terminal.turnId) return;
    this.terminalKeys.add(terminal.key);
    this.endedMainTurnIds.add(terminal.turnId);
    this.settleTurnEndWaiters();
    if (active?.started === true && (active.turnId === undefined || active.turnId === terminal.turnId)) {
      active.terminated = true;
    }
    const outcome = turnOutcomeEvent(terminal, terminal.sessionId);

    if (outcome.type === "stream_complete") {
      if (terminal.reason === "cancelled") this.reverseRpc.cancelAll("Turn cancelled");
      this.emitStreamEvent(this.markReclaimed(outcome));
      this.settleTurn(terminal.turnId, { status: terminal.reason === "cancelled" ? "cancelled" : "finished" });
      return;
    }

    this.reverseRpc.cancelAll("Turn ended");
    const terminalProviderCode = terminal.error?.details?.["providerErrorCode"];
    let emittedOutcome = outcome;
    if (isBusinessMembershipRevoked(terminalProviderCode, outcome.detail)) {
      emittedOutcome = { ...outcome, message: this.notifyBusinessMembershipRevoked() };
    }
    this.log("Session turn failed", new Error(`${outcome.code}: ${outcome.detail}`));
    this.emitStreamEvent(this.markReclaimed(emittedOutcome));
    if (terminal.error !== undefined) {
      this.suppressedError = { code: terminal.error.code, message: terminal.error.message };
    }
    this.settleTurn(terminal.turnId, { status: "failed" });
  }

  private markReclaimed(outcome: TurnOutcomeEvent): TurnOutcomeEvent & { readonly _reclaimed?: true } {
    return this.reclaimingTurn ? { ...outcome, _reclaimed: true } : outcome;
  }

  private consumeSuppressedError(code: string, message: string): boolean {
    const suppressed = this.suppressedError;
    if (suppressed === undefined) return false;
    this.suppressedError = undefined;
    return suppressed.code === code && suppressed.message === message;
  }

  private notifyBusinessMembershipRevoked(): string {
    const message = formatBusinessMembershipRevokedMessage(this.getBusinessWorkspaceName?.());
    this.onBusinessMembershipRevoked?.(this.session);
    return message;
  }

  private emitError(error: unknown, phase: ErrorPhase, options?: { readonly terminal?: boolean }): void {
    const described = describeCaughtRuntimeError(error, (err) =>
      isKimiError(err) ? { code: err.code, details: err.details } : undefined,
    );
    let message = described.message;
    if (described.membershipRevoked) {
      message = this.notifyBusinessMembershipRevoked();
    }
    this.log(`Session ${phase} error`, error);
    this.emitStreamEvent({
      type: "error",
      code: described.code,
      message,
      detail: described.detail,
      ...(described.providerErrorCode === undefined
        ? {}
        : { providerErrorCode: described.providerErrorCode }),
      phase,
      _sessionId: this.session.id,
      terminal: options?.terminal,
    });
  }

  private emitStreamEvent(event: UIStreamEvent | { type: string; payload: unknown }): void {
    for (const webviewId of this.webviewIds) {
      this.broadcast(Events.StreamEvent, event, webviewId);
    }
  }

  private emitTurnContinue(): void {
    this.emitStreamEvent({ type: "TurnContinue", payload: {}, _sessionId: this.id });
  }

  private settleTurn(turnId: number, result: PromptResult): void {
    if (this.unpromptedTurnId !== turnId) {
      this.settlePrompt(result);
      return;
    }
    this.unpromptedTurnId = undefined;
    this.notifyActiveWorkSettled();
  }

  private settlePrompt(result: PromptResult, active = this.activePrompt, release = true): void {
    if (active === undefined) return;
    if (!active.settled) {
      active.settled = true;
      active.resolve(result);
    }
    if (release && this.activePrompt === active) {
      this.activePrompt = undefined;
      this.notifyActiveWorkSettled();
    }
  }

  private failSubmission(active: ActivePrompt, error: unknown): void {
    if (active.settled) return;
    this.emitError(error, active.started ? "runtime" : "preflight");
    this.settlePrompt({ status: "failed" }, active, !active.started || active.terminated);
  }

  private waitForTurnEnd(turnId: number): Promise<void> {
    if (this.endedMainTurnIds.has(turnId)) return Promise.resolve();
    return new Promise((resolve) => this.mainTurnEndedWaiters.add(resolve));
  }

  private settleTurnEndWaiters(): void {
    for (const resolve of this.mainTurnEndedWaiters) resolve();
    this.mainTurnEndedWaiters.clear();
  }

  private trackBackgroundAgents(event: Event): void {
    if (event.type === "subagent.spawned" && event.runInBackground) {
      this.backgroundAgentIds.add(event.subagentId);
      return;
    }
    if (
      event.type === "subagent.completed" ||
      event.type === "subagent.failed" ||
      event.type === "subagent.cancelled"
    ) {
      this.backgroundAgentIds.delete(event.subagentId);
    }
  }

  private isStaleMainEvent(event: Event): boolean {
    if (event.agentId !== "main" || !("turnId" in event) || typeof event.turnId !== "number") return false;
    if (this.endedMainTurnIds.has(event.turnId)) return true;
    if (event.type === "turn.started" && this.activePrompt?.started === false) return false;
    const fenced = this.activePrompt?.started === true ? this.activePrompt.turnId : this.unpromptedTurnId;
    return fenced !== undefined && fenced !== event.turnId;
  }

  private isTurnProgressEvent(event: Event): boolean {
    if (this.backgroundAgentIds.has(event.agentId)) return false;
    if ("turnId" in event && typeof event.turnId === "number") return true;
    if (event.type === "subagent.spawned") return !event.runInBackground;
    return event.type === "subagent.started" || event.type === "subagent.suspended";
  }

  private get hasActiveWork(): boolean {
    return this.activePrompt !== undefined || this.hostActionActive || this.unpromptedTurnId !== undefined;
  }

  private waitForActiveWorkToSettle(): Promise<void> {
    if (!this.hasActiveWork) return Promise.resolve();
    return new Promise((resolve) => {
      this.activeWorkSettledWaiters.add(resolve);
    });
  }

  private notifyActiveWorkSettled(): void {
    if (!this.hasActiveWork) {
      for (const resolve of this.activeWorkSettledWaiters) resolve();
      this.activeWorkSettledWaiters.clear();
    }
    if (!this.isBusy) {
      for (const resolve of this.idleWaiters) resolve();
      this.idleWaiters.clear();
    }
  }

  private ensureOpen(): void {
    if (this.closed) throw new Error("Session is closed.");
  }
}

export function toSdkPromptInput(input: string | LegacyContentPart[]): string | PromptInput {
  if (typeof input === "string") return input;
  const parts: SdkContentPart[] = [];
  for (const part of input) {
    switch (part.type) {
      case "text":
        parts.push({ type: "text", text: part.text });
        break;
      case "image_url":
        parts.push({
          type: "image_url",
          imageUrl: {
            url: part.image_url.url,
            ...(part.image_url.id === null || part.image_url.id === undefined ? {} : { id: part.image_url.id }),
          },
        });
        break;
      case "video_url":
        parts.push({
          type: "video_url",
          videoUrl: {
            url: part.video_url.url,
            ...(part.video_url.id === null || part.video_url.id === undefined ? {} : { id: part.video_url.id }),
          },
        });
        break;
      case "audio_url":
      case "think":
        break;
    }
  }
  return parts as PromptInput;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function withTimeout(work: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([work.then(() => true), timedOut]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
