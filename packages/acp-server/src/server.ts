import { readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

import {
  agent,
  type AgentApp,
  type AgentCapabilities,
  type AuthenticateRequest,
  type AvailableCommand,
  type AuthenticateResponse,
  type CancelNotification,
  type ClientCapabilities,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type ContentBlock,
  type DeleteSessionRequest,
  type DeleteSessionResponse,
  type ForkSessionRequest,
  type ForkSessionResponse,
  type Implementation,
  type InitializeRequest,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type LogoutRequest,
  type LogoutResponse,
  methods,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  RequestError,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SessionInfo,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
} from '@agentclientprotocol/sdk';
import type {
  AgentHandle,
  Klient,
  SessionHandle,
  SessionSummary,
} from '@moonshot-ai/klient';
import { ErrorCodes, isError2, type IEventBus, type ISessionMediaStore, type SentPrompt, type TodoItem, type VisibilityClientKind } from '@moonshot-ai/agent-core-v2';
import type { AcpHistoryMessage } from './replay';
import { sameDir } from '@moonshot-ai/agent-core-v2/_base/utils/workdir-slug';
import { RPCError } from '@moonshot-ai/klient';

import type { AcpClient } from './acp-client';
import type { IAcpConnection } from './acp-fs';
import { buildTerminalAuthMethod, TERMINAL_AUTH_METHOD } from './auth-methods';
import { bindListedDefaultModel, findUsableModel, type ModelSearch } from './available-model';
import { acpMcpServersToConfigRecord } from './convert';
import type { EngineChoices } from './engine-choices';
import { log } from './log';
import { isAcpModeId, type AcpModeId } from './modes';
import { AcpSession, rethrowSessionBusy, type SteeringResponse } from './session';
import { negotiateVersion } from './version';

const SESSION_NOT_FOUND_CODE = 40404;
const RESOURCE_NOT_FOUND_CODE = -32002;
const ACP_VISIBILITY_KIND = 'acp' satisfies VisibilityClientKind;

function isSessionNotFound(error: unknown): boolean {
  return (
    (error instanceof RPCError && error.code === SESSION_NOT_FOUND_CODE) ||
    (isError2(error) && error.code === ErrorCodes.SESSION_NOT_FOUND)
  );
}

function unknownSession(sessionId: string): RequestError {
  return new RequestError(RESOURCE_NOT_FOUND_CODE, `Resource not found: Unknown sessionId: ${sessionId}`, { sessionId });
}

export interface SlashCommandsSnapshot {
  readonly commands: ReadonlyArray<AvailableCommand>;
  readonly skillCommandMap?: ReadonlyMap<string, string>;
}

export type SlashCommandsResolver =
  | ReadonlyArray<AvailableCommand>
  | SlashCommandsSnapshot
  | ((
      session: SessionHandle,
    ) =>
      | Promise<ReadonlyArray<AvailableCommand> | SlashCommandsSnapshot>
      | ReadonlyArray<AvailableCommand>
      | SlashCommandsSnapshot);

export interface AcpServerOptions {
  readonly agentInfo?: Implementation;
  readonly disableAuth?: boolean;
  readonly terminalAuthEnv?: Readonly<Record<string, string>>;
  readonly terminalAuthLegacyCommand?: string;
  readonly resolveMediaStore?: (sessionId: string) => ISessionMediaStore | undefined;
  readonly resolveSessionMode?: (sessionId: string) => AcpModeId | undefined;
  readonly resolvePolicyWarnings?: (sessionId: string) => readonly string[];
  readonly resolveTodos?: (sessionId: string) => readonly TodoItem[];
  readonly resolveMainAgentBus: (sessionId: string) => IEventBus | undefined;
  readonly resolveTranscript?: (sessionId: string) => Promise<readonly AcpHistoryMessage[] | undefined>;
  readonly closeOutdatedSession?: (sessionId: string) => Promise<void>;
  readonly slashCommands?: SlashCommandsResolver;
  readonly agentProfile?: string;
  readonly engineChoices?: EngineChoices;
  readonly sentPrompts?: (sessionId: string) => readonly SentPrompt[];
  readonly undoTurns?: (sessionId: string, turns: number) => Promise<readonly TodoItem[] | undefined>;
}

interface SessionState {
  readonly configOptions: Awaited<ReturnType<AcpSession['configOptions']>>;
  readonly modes: ReturnType<AcpSession['modeState']>;
}

export class AcpServer {
  private clientCapabilities: ClientCapabilities | undefined;
  private readonly agentInfo: Implementation | undefined;
  private readonly disableAuth: boolean;
  private readonly terminalAuthEnv: Readonly<Record<string, string>> | undefined;
  private readonly terminalAuthLegacyCommand: string | undefined;
  private readonly resolveMediaStore: ((sessionId: string) => ISessionMediaStore | undefined) | undefined;
  private readonly resolveSessionMode: AcpServerOptions['resolveSessionMode'];
  private readonly resolvePolicyWarnings: AcpServerOptions['resolvePolicyWarnings'];
  private readonly shownPolicyWarnings = new Set<string>();
  private readonly resolveTodos: AcpServerOptions['resolveTodos'];
  private readonly resolveMainAgentBus: AcpServerOptions['resolveMainAgentBus'];
  private readonly resolveTranscript: AcpServerOptions['resolveTranscript'];
  private readonly closeOutdatedSession: AcpServerOptions['closeOutdatedSession'];
  private readonly resolveSlashCommands: (
    session: SessionHandle,
  ) => Promise<ReadonlyArray<AvailableCommand> | SlashCommandsSnapshot>;
  private readonly agentProfile: string | undefined;
  private readonly engineChoices: EngineChoices | undefined;
  private readonly sentPrompts: AcpServerOptions['sentPrompts'];
  private readonly undoTurns: AcpServerOptions['undoTurns'];
  private readonly sessions = new Map<string, AcpSession>();
  private readonly lastStep = new Map<string, Promise<unknown>>();

  constructor(
    private readonly conn: AcpClient,
    private readonly klient: Klient,
    private readonly acpConnection: IAcpConnection,
    opts: AcpServerOptions,
  ) {
    this.agentInfo = opts.agentInfo;
    this.disableAuth = opts.disableAuth ?? false;
    this.terminalAuthEnv = opts.terminalAuthEnv;
    this.terminalAuthLegacyCommand = opts.terminalAuthLegacyCommand;
    this.resolveMediaStore = opts.resolveMediaStore;
    this.resolveSessionMode = opts.resolveSessionMode;
    this.resolvePolicyWarnings = opts.resolvePolicyWarnings;
    this.resolveTodos = opts.resolveTodos;
    this.resolveMainAgentBus = opts.resolveMainAgentBus;
    this.resolveTranscript = opts.resolveTranscript;
    this.closeOutdatedSession = opts.closeOutdatedSession;
    this.agentProfile = opts.agentProfile;
    this.engineChoices = opts.engineChoices;
    this.sentPrompts = opts.sentPrompts;
    this.undoTurns = opts.undoTurns;
    const slashCommands = opts.slashCommands;
    this.resolveSlashCommands =
      typeof slashCommands === 'function'
        ? async (session) => slashCommands(session)
        : async () => slashCommands ?? [];
  }

  get clientCaps(): ClientCapabilities | undefined {
    return this.clientCapabilities;
  }

  getSession(sessionId: string): AcpSession | undefined {
    return this.sessions.get(sessionId);
  }

  async initialize(params: InitializeRequest): Promise<InitializeResponse> {
    this.clientCapabilities = params.clientCapabilities;
    this.acpConnection.bindFsCapabilities(params.clientCapabilities?.fs);
    this.acpConnection.bindTerminalCapability(params.clientCapabilities?.terminal === true);
    const negotiated = negotiateVersion(params.protocolVersion);

    const agentCapabilities: AgentCapabilities = {
      loadSession: true,
      promptCapabilities: {
        image: true,
        audio: false,
        embeddedContext: true,
      },
      sessionCapabilities: {
        list: {},
        resume: {},
        close: {},
        delete: {},
        fork: {},
        additionalDirectories: {},
      },
      mcpCapabilities: { http: true, sse: true },
      auth: { logout: {} },
    };

    return {
      protocolVersion: negotiated.protocolVersion,
      agentCapabilities,
      authMethods: [
        this.terminalAuthEnv !== undefined || this.terminalAuthLegacyCommand !== undefined
          ? buildTerminalAuthMethod({
              env: this.terminalAuthEnv,
              legacyCommand: this.terminalAuthLegacyCommand,
            })
          : TERMINAL_AUTH_METHOD,
      ],
      ...(this.agentInfo ? { agentInfo: this.agentInfo } : {}),
      _meta: { steering: { supported: true } },
    };
  }

  async newSession(params: NewSessionRequest): Promise<NewSessionResponse> {
    await this.ensureAuthed();
    await assertWorkingDirectory(params.cwd);
    await assertAdditionalDirectories(params.additionalDirectories);
    const meta = await this.klient.global.sessions.create({
      workDir: params.cwd,
      additionalDirs: params.additionalDirectories,
      mcpServers: acpMcpServersToConfigRecord(params.mcpServers),
      environmentId: 'local',
      agentProfile: this.agentProfile,
    }).catch((error: unknown) => {
      if (this.agentProfile === undefined) throw error;
      const details = error instanceof Error ? error.message : String(error);
      throw RequestError.internalError({ details }, `Cannot start a session with agent "${this.agentProfile}": ${details}`);
    });
    return { sessionId: meta.id, ...(await this.activateSession(meta.id)) };
  }

  async unstable_forkSession(params: ForkSessionRequest): Promise<ForkSessionResponse> {
    await this.ensureAuthed();
    await assertAdditionalDirectories(params.additionalDirectories);
    if (params.mcpServers !== undefined && params.mcpServers.length > 0) {
      log.warn('acp: session/fork ignores mcpServers (engine fork keeps the source servers)', {
        servers: params.mcpServers.map((server) => server.name),
      });
    }
    let forkedId: string;
    try {
      forkedId = (await this.klient.session(params.sessionId).fork({
        additionalDirs: params.additionalDirectories ?? [],
      })).id;
    } catch (error) {
      if (isSessionNotFound(error)) {
        throw unknownSession(params.sessionId);
      }
      rethrowSessionBusy(error);
    }
    const restored = await this.klient.session(forkedId).restore();
    if (!restored) {
      throw RequestError.internalError({ sessionId: params.sessionId }, `The fork ${forkedId} could not be opened`);
    }
    const state = await this.activateSession(forkedId);
    setTimeout(() => {
      void this.sessions.get(forkedId)?.emitUsageUpdate();
    }, 0);
    return { sessionId: forkedId, ...state };
  }

  async loadSession(params: LoadSessionRequest): Promise<LoadSessionResponse> {
    return this.inOrder(params.sessionId, () => this.replaySession(params));
  }

  private async replaySession(params: LoadSessionRequest): Promise<LoadSessionResponse> {
    await this.ensureAuthed();
    const acpSession = await this.resumeAcpSession(params, 'replayed');
    const summary = await this.klient.global.sessions.get(params.sessionId);
    await acpSession.replayHistory(summary?.cwd ?? params.cwd);
    await acpSession.replayPlan(this.resolveTodos?.(params.sessionId) ?? []);
    await acpSession.emitUsageUpdate();
    return this.announceSession(acpSession);
  }

  async resumeSession(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    return this.inOrder(params.sessionId, async () => {
      await this.ensureAuthed();
      const acpSession = await this.resumeAcpSession(params, 'kept');
      await acpSession.emitUsageUpdate();
      return this.announceSession(acpSession);
    });
  }

  private async inOrder<T>(sessionId: string, step: () => Promise<T>): Promise<T> {
    const previous = this.lastStep.get(sessionId);
    const answer = previous === undefined ? step() : previous.then(step);
    const settled = Promise.allSettled([answer]);
    this.lastStep.set(sessionId, settled);
    try {
      return await answer;
    } finally {
      if (this.lastStep.get(sessionId) === settled) this.lastStep.delete(sessionId);
    }
  }

  async listSessions(params: ListSessionsRequest): Promise<ListSessionsResponse> {
    const cwd = params.cwd ?? undefined;
    // The ACP cursor is opaque to clients but is the keyset boundary of the
    // underlying listing. Filtering a page by cwd happens after it is fetched,
    // so `nextCursor` still names the underlying page boundary; forwarding it
    // as `before` lets a paginating client keep advancing past filtered-out
    // entries without skipping or repeating any session.
    const page = await this.klient.global.sessions.list({
      visibility: ACP_VISIBILITY_KIND,
      ...(params.cursor ? { before: params.cursor } : {}),
    });
    const items = cwd === undefined ? page.items : await summariesInDirectory(page.items, cwd);
    const sessions: SessionInfo[] = items.map(sessionSummaryToSessionInfo);
    return { sessions, nextCursor: page.nextCursor ?? null };
  }

  async closeSession(params: CloseSessionRequest): Promise<CloseSessionResponse | void> {
    return this.inOrder(params.sessionId, () => this.endSession(params));
  }

  async closeAllSessions(): Promise<void> {
    await Promise.allSettled([...this.sessions.keys()].map((sessionId) => this.closeSession({ sessionId })));
  }

  private async endSession(params: CloseSessionRequest): Promise<void> {
    const acpSession = this.sessions.get(params.sessionId);
    this.sessions.delete(params.sessionId);
    acpSession?.stopWork();
    await acpSession?.prepareToEnd();
    try {
      await this.klient.session(params.sessionId).close();
    } finally {
      acpSession?.dispose();
    }
  }

  async deleteSession(params: DeleteSessionRequest): Promise<DeleteSessionResponse> {
    return this.inOrder(params.sessionId, () => this.removeSession(params));
  }

  private async removeSession(params: DeleteSessionRequest): Promise<DeleteSessionResponse> {
    const acpSession = this.sessions.get(params.sessionId);
    this.sessions.delete(params.sessionId);
    await acpSession?.prepareToEnd();
    try {
      await this.klient.session(params.sessionId).delete();
    } catch (error) {
      const failure = isSessionNotFound(error) ? await this.whyNotDeleted(params.sessionId) : error;
      if (failure !== undefined) {
        if (acpSession !== undefined) {
          acpSession.keepOpen();
          this.sessions.set(params.sessionId, acpSession);
        }
        rethrowSessionBusy(failure);
      }
    }
    acpSession?.dispose();
    return {};
  }

  private async whyNotDeleted(sessionId: string): Promise<unknown> {
    try {
      if ((await this.klient.global.sessions.get(sessionId)) !== undefined) {
        return RequestError.invalidParams({ sessionId }, `Session ${sessionId} was not deleted because its project no longer exists.`);
      }
      const { sessionsDir } = await this.klient.global.env();
      const folder = await findSessionFolder(sessionsDir, sessionId);
      if (folder === undefined) return undefined;
      return RequestError.internalError({ sessionId }, `Session ${sessionId} was not deleted: its folder still exists at ${folder}`);
    } catch (error) {
      return error;
    }
  }

  async authenticate(params: AuthenticateRequest): Promise<AuthenticateResponse | void> {
    if (params.methodId !== 'login') {
      throw RequestError.invalidParams(
        { methodId: params.methodId },
        `Unknown auth method: ${params.methodId}`,
      );
    }
    await this.ensureAuthed();
  }

  async logout(_params: LogoutRequest): Promise<LogoutResponse | void> {
    await this.klient.global.auth.logout();
  }

  async prompt(params: PromptRequest, signal?: AbortSignal): Promise<PromptResponse> {
    const acpSession = this.sessions.get(params.sessionId);
    if (!acpSession) {
      throw unknownSession(params.sessionId);
    }
    if (signal === undefined) {
      return acpSession.prompt(params.prompt);
    }
    const onAbort = (): void => {
      try {
        acpSession.cancelPrompt();
      } catch (error) {
        log.warn('acp: error while cancelling session', {
          sessionId: params.sessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const answer = acpSession.prompt(params.prompt);
      if (signal.aborted) onAbort();
      return await answer;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  async steer(params: SessionSteeringParams): Promise<SteeringResponse> {
    const acpSession = this.sessions.get(params.sessionId);
    if (!acpSession) {
      throw unknownSession(params.sessionId);
    }
    return acpSession.steer(params.prompt);
  }

  async cancel(params: CancelNotification): Promise<void> {
    const acpSession = this.sessions.get(params.sessionId);
    if (!acpSession) {
      log.warn('acp: cancel for unknown sessionId', { sessionId: params.sessionId });
      return;
    }
    try {
      acpSession.cancel();
    } catch (error) {
      log.warn('acp: error while cancelling session', {
        sessionId: params.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async setSessionMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse | void> {
    const acpSession = this.sessions.get(params.sessionId);
    if (!acpSession) {
      throw unknownSession(params.sessionId);
    }
    if (!isAcpModeId(params.modeId)) {
      throw RequestError.invalidParams(
        { modeId: params.modeId },
        `Unknown modeId: ${params.modeId}`,
      );
    }
    await acpSession.setMode(params.modeId).catch(rethrowSessionBusy);
  }

  async setSessionConfigOption(
    params: SetSessionConfigOptionRequest,
  ): Promise<SetSessionConfigOptionResponse> {
    const acpSession = this.sessions.get(params.sessionId);
    if (!acpSession) {
      throw unknownSession(params.sessionId);
    }
    const value = (params as { value: unknown }).value;
    switch (params.configId) {
      case 'model':
        await this.setModel(acpSession, String(value));
        break;
      case 'mode': {
        if (!isAcpModeId(value)) {
          throw RequestError.invalidParams({ modeId: value }, `Unknown modeId: ${String(value)}`);
        }
        await acpSession.setMode(value).catch(rethrowSessionBusy);
        break;
      }
      case 'thinking': {
        const accepted = await acpSession.setThinking(String(value)).catch(rethrowSessionBusy);
        if (!accepted) {
          throw RequestError.invalidParams(
            { configId: params.configId, value },
            `Unknown thinking value: ${String(value)}`,
          );
        }
        break;
      }
      default:
        throw RequestError.invalidParams(
          { configId: params.configId },
          `Unknown configId: ${params.configId}`,
        );
    }
    return { configOptions: await acpSession.configOptions() };
  }

  async setSessionModel(params: SetSessionModelParams): Promise<Record<string, unknown>> {
    const acpSession = this.sessions.get(params.sessionId);
    if (!acpSession) {
      throw unknownSession(params.sessionId);
    }
    await this.setModel(acpSession, params.modelId);
    return {};
  }

  private async setModel(acpSession: AcpSession, modelId: string): Promise<void> {
    try {
      await acpSession.setModel(modelId);
    } catch (error) {
      if (await acpSession.offersModel(modelId)) rethrowSessionBusy(error);
      throw RequestError.invalidParams({ modelId }, `Unknown modelId: ${modelId}`);
    }
  }

  private async resumeAcpSession(params: LoadSessionRequest | ResumeSessionRequest, cards: 'kept' | 'replayed'): Promise<AcpSession> {
    const { sessionId } = params;
    await this.assertSessionDirectory(sessionId, params.cwd);
    const saved = (await this.klient.global.sessions.get(sessionId))?.additionalDirs;
    await assertAdditionalDirectories(params.additionalDirectories, saved);
    await this.closeOutdatedSession?.(sessionId).catch(rethrowSessionBusy);
    const previous = this.sessions.get(sessionId);
    previous?.holdMcpWarnings(true);
    let acpSession: AcpSession;
    try {
      const restored = await this.klient.session(sessionId).restore({
        mcpServers: params.mcpServers === undefined ? undefined : (acpMcpServersToConfigRecord(params.mcpServers) ?? {}),
        additionalDirs: params.additionalDirectories ?? [],
        additionalDirsMode: 'replace',
      }).catch(rethrowSessionBusy);
      if (!restored) throw unknownSession(sessionId);
      await previous?.stopPrompt();
      acpSession = await this.wireSession(sessionId);
    } catch (error) {
      previous?.holdMcpWarnings(false);
      throw error;
    }
    if (previous !== undefined) {
      acpSession.adoptAgentStartedTurns(previous);
      if (cards === 'kept') {
        acpSession.adoptCards(previous);
        acpSession.adoptReportedMcpServers(previous);
      }
      previous.dispose();
    }
    this.sessions.set(sessionId, acpSession);
    return acpSession;
  }

  private async assertSessionDirectory(sessionId: string, cwd: string): Promise<void> {
    const sessionCwd = (await this.klient.global.sessions.get(sessionId))?.cwd;
    if (sessionCwd === undefined || sameDir(sessionCwd, cwd)) return;
    const [sessionTarget, target] = await Promise.all([realpathOrUndefined(sessionCwd), realpathOrUndefined(cwd)]);
    if (sessionTarget !== undefined && target !== undefined && sameDir(sessionTarget, target)) return;
    throw RequestError.invalidParams(
      { sessionId, cwd, sessionCwd },
      sessionTarget === undefined
        ? `Session ${sessionId} belongs to ${sessionCwd}, which no longer exists. If that folder was moved or renamed, create a link at ${sessionCwd} that points to its new location and load the session again.`
        : `Session ${sessionId} belongs to ${sessionCwd}, not ${cwd}. Load it with cwd set to ${sessionCwd}.`,
    );
  }

  private async wireSession(sessionId: string): Promise<AcpSession> {
    const session = this.klient.session(sessionId);
    await this.bindDefaultModel(session.agent('main'));
    const hostCommands = await this.resolveSlashCommands(session);
    const acpSession = new AcpSession(
      this.conn,
      this.klient,
      sessionId,
      this.acpConnection,
      Boolean(this.clientCapabilities?.elicitation?.form),
      this.resolveMediaStore,
      this.resolveMainAgentBus,
      hostCommands,
      Boolean(this.clientCapabilities?.session?.notices),
      this.resolveTranscript,
      this.engineChoices,
      this.sentPrompts,
      this.undoTurns,
    );
    await acpSession.init(() => this.resolveSessionMode?.(sessionId));
    return acpSession;
  }

  private async activateSession(sessionId: string): Promise<SessionState> {
    const acpSession = await this.wireSession(sessionId);
    this.sessions.set(sessionId, acpSession);
    return this.announceSession(acpSession);
  }

  private async announceSession(acpSession: AcpSession): Promise<SessionState> {
    const state = { configOptions: await acpSession.configOptions(), modes: acpSession.modeState() };
    const policyWarnings = this.newPolicyWarnings(acpSession.sessionId);
    setTimeout(() => {
      void acpSession.announced(policyWarnings);
    }, 0);
    return state;
  }

  private newPolicyWarnings(sessionId: string): readonly string[] {
    return (this.resolvePolicyWarnings?.(sessionId) ?? []).filter((warning) => {
      const key = `${sessionId} ${warning}`;
      if (this.shownPolicyWarnings.has(key)) return false;
      this.shownPolicyWarnings.add(key);
      return true;
    });
  }

  private async bindDefaultModel(agent: AgentHandle): Promise<void> {
    try {
      if ((await agent.getModel()).length > 0) return;
      await bindListedDefaultModel(this.klient, agent);
    } catch (error) {
      log.warn('acp: default model binding skipped', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async ensureAuthed(): Promise<void> {
    if (this.disableAuth) return;
    let failure: unknown;
    try {
      await this.klient.global.auth.ensureReady();
      return;
    } catch (error) {
      failure = error;
      log.info('acp: auth readiness probe failed, trying the OAuth summary', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    const search = await findUsableModel(this.klient);
    if (search.found) return;
    const summaries = await this.klient.global.auth.summarize();
    if (!summaries.some((s) => s.loggedIn)) {
      throw RequestError.authRequired(undefined, (await this.unreadableConfig()) ?? misconfiguredModel(failure, search));
    }
  }

  private async unreadableConfig(): Promise<string | undefined> {
    const diagnostics = await this.klient.global.config.diagnostics();
    return diagnostics.find(({ severity }) => severity === 'error')?.message;
  }
}

function misconfiguredModel(error: unknown, { hasModels, missingKey }: ModelSearch): string | undefined {
  if (!(error instanceof Error)) return undefined;
  if (error.name === 'AuthCredentialEnvMissingError') return error.message;
  if (error.name !== 'AuthModelNotResolvedError') return undefined;
  return missingKey ?? (hasModels ? undefined : error.message);
}

const SET_SESSION_MODEL_METHOD = 'session/set_model';
const SESSION_STEERING_METHOD = '_session/steering';

export interface SessionSteeringParams {
  readonly sessionId: string;
  readonly prompt: readonly ContentBlock[];
}

function parseSessionSteeringParams(params: unknown): SessionSteeringParams {
  const { sessionId, prompt } = (params ?? {}) as Record<string, unknown>;
  if (typeof sessionId !== 'string' || !Array.isArray(prompt)) {
    throw RequestError.invalidParams(
      params,
      '_session/steering expects { sessionId: string, prompt: ContentBlock[] }',
    );
  }
  return { sessionId, prompt: prompt as readonly ContentBlock[] };
}

export interface SetSessionModelParams {
  readonly sessionId: string;
  readonly modelId: string;
}

function parseSetSessionModelParams(params: unknown): SetSessionModelParams {
  const { sessionId, modelId } = (params ?? {}) as Record<string, unknown>;
  if (typeof sessionId !== 'string' || typeof modelId !== 'string') {
    throw RequestError.invalidParams(
      params,
      'session/set_model expects { sessionId: string, modelId: string }',
    );
  }
  return { sessionId, modelId };
}

export function createAcpAgentApp(getServer: () => AcpServer | Promise<AcpServer>): AgentApp {
  return agent({ name: 'kimi-code-acp' })
    .onRequest(methods.agent.initialize, async (ctx) => (await getServer()).initialize(ctx.params))
    .onRequest(methods.agent.authenticate, async (ctx) => (await getServer()).authenticate(ctx.params))
    .onRequest(methods.agent.logout, async (ctx) => (await getServer()).logout(ctx.params))
    .onRequest(methods.agent.session.new, async (ctx) => (await getServer()).newSession(ctx.params))
    .onRequest(methods.agent.session.load, async (ctx) => (await getServer()).loadSession(ctx.params))
    .onRequest(methods.agent.session.resume, async (ctx) => (await getServer()).resumeSession(ctx.params))
    .onRequest(methods.agent.session.list, async (ctx) => (await getServer()).listSessions(ctx.params))
    .onRequest(methods.agent.session.close, async (ctx) => (await getServer()).closeSession(ctx.params))
    .onRequest(methods.agent.session.delete, async (ctx) => (await getServer()).deleteSession(ctx.params))
    .onRequest(methods.agent.session.fork, async (ctx) =>
      (await getServer()).unstable_forkSession(ctx.params),
    )
    .onRequest(methods.agent.session.setMode, async (ctx) =>
      (await getServer()).setSessionMode(ctx.params),
    )
    .onRequest(methods.agent.session.setConfigOption, async (ctx) =>
      (await getServer()).setSessionConfigOption(ctx.params),
    )
    .onRequest(methods.agent.session.prompt, async (ctx) =>
      (await getServer()).prompt(ctx.params, ctx.signal),
    )
    .onNotification(methods.agent.session.cancel, async (ctx) =>
      (await getServer()).cancel(ctx.params),
    )
    .onRequest(SET_SESSION_MODEL_METHOD, parseSetSessionModelParams, async (ctx) =>
      (await getServer()).setSessionModel(ctx.params),
    )
    .onRequest(SESSION_STEERING_METHOD, parseSessionSteeringParams, async (ctx) =>
      (await getServer()).steer(ctx.params),
    );
}

function ignoreMissing(error: unknown): undefined {
  const { code } = error as NodeJS.ErrnoException;
  if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
  throw error;
}

async function findSessionFolder(sessionsDir: string, sessionId: string): Promise<string | undefined> {
  for (const project of (await readdir(sessionsDir).catch(ignoreMissing)) ?? []) {
    const folder = join(sessionsDir, project);
    const sessions = await readdir(folder).catch(ignoreMissing);
    if (sessions?.includes(sessionId) === true) return join(folder, sessionId);
  }
  return undefined;
}

async function assertWorkingDirectory(cwd: string): Promise<void> {
  if (!isAbsolute(cwd)) {
    throw RequestError.invalidParams({ cwd }, `cwd must be an absolute path: ${cwd}`);
  }
  const directory = await stat(cwd).catch(ignoreMissing);
  if (directory?.isDirectory() === true) return;
  throw RequestError.invalidParams({ cwd }, `cwd is not an existing directory: ${cwd}`);
}

async function realpathOrUndefined(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

async function summariesInDirectory(items: readonly SessionSummary[], cwd: string): Promise<readonly SessionSummary[]> {
  const target = await realpathOrUndefined(cwd);
  if (target === undefined) return filterSessionSummariesByCwd(items, cwd);
  const aliases = new Set<string>();
  await Promise.all([...new Set(items.flatMap((item) => item.cwd ?? []))].map(async (dir) => {
    const resolved = await realpathOrUndefined(dir);
    if (resolved !== undefined && sameDir(resolved, target)) aliases.add(dir);
  }));
  return items.filter((item) => item.cwd === undefined || sameDir(item.cwd, cwd) || aliases.has(item.cwd));
}

export function filterSessionSummariesByCwd(
  items: readonly SessionSummary[],
  cwd: string | undefined,
): readonly SessionSummary[] {
  if (cwd === undefined) return items;
  return items.filter((s) => s.cwd === undefined || sameDir(s.cwd, cwd));
}

async function assertAdditionalDirectories(
  dirs: readonly string[] | undefined,
  saved: readonly string[] = [],
): Promise<void> {
  for (const dir of dirs ?? []) {
    if (!isAbsolute(dir)) {
      throw RequestError.invalidParams({ additionalDirectory: dir }, `additionalDirectories must be absolute paths: ${dir}`);
    }
    if (saved.some((savedDir) => sameDir(savedDir, dir))) continue;
    const isDirectory = await stat(dir).then((entry) => entry.isDirectory(), () => false);
    if (!isDirectory) {
      throw RequestError.invalidParams({ additionalDirectory: dir }, `additionalDirectories must name existing directories: ${dir}`);
    }
  }
}

function sessionSummaryToSessionInfo(summary: SessionSummary): SessionInfo {
  let updatedAt: string | null = null;
  if (typeof summary.updatedAt === 'number' && Number.isFinite(summary.updatedAt)) {
    const date = new Date(summary.updatedAt);
    if (!Number.isNaN(date.getTime())) {
      updatedAt = date.toISOString();
    }
  }
  const titleRaw = summary.title;
  const title = typeof titleRaw === 'string' && titleRaw.length > 0 ? titleRaw : null;
  return {
    sessionId: summary.id,
    cwd: summary.cwd ?? '',
    title,
    updatedAt,
    ...(summary.additionalDirs === undefined ? {} : { additionalDirectories: [...summary.additionalDirs] }),
  };
}
