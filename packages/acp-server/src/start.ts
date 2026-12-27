import { Readable, Writable } from 'node:stream';
import { setImmediate, setTimeout as sleep } from 'node:timers/promises';

import { ndJsonStream, type AgentConnection, type Stream } from '@agentclientprotocol/sdk';
import {
  bootstrap,
  closeSessionById,
  ErrorCodes,
  foldWireRecords,
  fromPersistentWireRecord,
  getLiveSessionById,
  IAgentEnvironmentOverlay,
  IAgentConversationUndoService,
  IAgentLifecycleService,
  IAgentLoopService,
  IAgentPermissionModeService,
  IAgentStateService,
  IAgentTodoService,
  IHostFileSystem,
  ISessionManager,
  ISessionRunGate,
  isError2,
  IAppendLogStore,
  IConfigService,
  IEventBus,
  IFlagService,
  SyncDescriptor,
  logSeed,
  MAIN_AGENT_ID,
  MODEL_CATALOG_SECTION,
  planKey,
  refreshesModelCatalogOnStart,
  resolveConfigPath,
  resolveKimiHome,
  resolveLoggingConfig,
  shutdownApp,
  type ClientKind,
  type ModelCatalogConfig,
  type Scope,
  type ScopeSeed,
  type WireRecord,
  ISessionMediaStore,
  IWireService,
} from '@moonshot-ai/agent-core-v2';
import type { Klient } from '@moonshot-ai/klient';
import { createKlient } from '@moonshot-ai/klient/memory';

import { acpClientFromContext } from './acp-client';
import { AcpConnection, AcpHostFileSystem, IAcpConnection } from './acp-fs';
import { AcpEnvironmentOverlay } from './acp-terminal';
import { engineChoices } from './engine-choices';
import { log } from './log';
import { DEFAULT_MODE_ID } from './modes';
import { AcpServer, type AcpServerOptions, createAcpAgentApp } from './server';

const ACP_CLIENT_KIND = 'acp' satisfies ClientKind;

export interface RunAcpServerOptions extends Omit<AcpServerOptions, 'resolveSessionMode' | 'resolvePolicyWarnings' | 'resolveTodos' | 'resolveMainAgentBus' | 'resolveMediaStore' | 'resolveTranscript' | 'closeOutdatedSession' | 'engineChoices' | 'sentPrompts' | 'undoTurns'> {
  readonly homeDir?: string;
  readonly configPath?: string;
  readonly input?: NodeJS.ReadableStream;
  readonly output?: NodeJS.WritableStream;
  readonly extraSeeds?: ScopeSeed;
  readonly signal?: AbortSignal;
  readonly skillDirs?: readonly string[];
  readonly agentFiles?: readonly string[];
}

const SESSION_CLOSE_TIMEOUT_MS = 3000;

export interface RunningAcpServer {
  readonly core: Scope;
  readonly klient: Klient;
  readonly conn: AgentConnection;
  close(): Promise<void>;
}

function redirectConsoleToStderr(): void {
  const sink = (...args: unknown[]): void => {
    process.stderr.write(`${args.map(String).join(' ')}\n`);
  };
  globalThis.console.log = sink;
  globalThis.console.info = sink;
  globalThis.console.warn = sink;
  globalThis.console.debug = sink;
}

export async function runAcpServerWithStream(
  stream: Stream,
  opts: RunAcpServerOptions = {},
): Promise<RunningAcpServer> {
  const homeDir = resolveKimiHome(opts.homeDir);
  const configPath = resolveConfigPath({ homeDir, configPath: opts.configPath });
  const logging = resolveLoggingConfig({ homeDir, env: process.env });
  const { app: core } = bootstrap(
    {
      homeDir,
      configPath,
      env: process.env,
      clientIdentity: {
        productName: opts.agentInfo?.name ?? 'kimi-code-acp',
        version: opts.agentInfo?.version ?? '0.0.0',
        platform: 'kimi_code_cli',
      },
      args: {
        clientKind: ACP_CLIENT_KIND,
        skillDirs: opts.skillDirs,
        agentFiles: opts.agentFiles,
      },
    },
    [
      ...logSeed(logging),
      [IAcpConnection, new SyncDescriptor(AcpConnection)],
      ...(opts.extraSeeds ?? []),
    ],
  );
  const sessionOverrides = core.accessor.get(ISessionManager).onWillCreateSession?.((event) => {
    event.contributeSeed(IHostFileSystem, new SyncDescriptor(AcpHostFileSystem));
    event.contributeSeed(IAgentEnvironmentOverlay, new SyncDescriptor(AcpEnvironmentOverlay));
  });
  await core.accessor.get(IFlagService).ready;

  const klient = createKlient({ scope: core });
  const acpConnection = core.accessor.get(IAcpConnection);

  let resolveServer!: (server: AcpServer) => void;

  const serverReady = new Promise<AcpServer>((resolve) => {
    resolveServer = resolve;
  });
  void serverReady.catch(() => {});
  const app = createAcpAgentApp(() => serverReady);
  const conn = app.connect(inArrivalOrder(stream));
  const client = acpClientFromContext(conn.client);
  acpConnection.bind(client);
  const server = new AcpServer(client, klient, acpConnection, {
    agentInfo: opts.agentInfo,
    disableAuth: opts.disableAuth,
    terminalAuthEnv: opts.terminalAuthEnv,
    terminalAuthLegacyCommand: opts.terminalAuthLegacyCommand,
    slashCommands: opts.slashCommands,
    agentProfile: opts.agentProfile,
    engineChoices: engineChoices(core),
    sentPrompts: (sessionId) =>
      getLiveSessionById(core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)?.accessor.get(IAgentConversationUndoService).sentPrompts() ?? [],
    undoTurns: async (sessionId, turns) => {
      const main = getLiveSessionById(core.accessor, sessionId)?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
      if (main === undefined) throw new Error('The session is not open.');
      const todos = main.accessor.get(IAgentTodoService);
      const before = JSON.stringify(todos.get());
      await main.accessor.get(IAgentConversationUndoService).undo(turns);
      return JSON.stringify(todos.get()) === before ? undefined : todos.get();
    },
    resolveSessionMode: (sessionId) => {
      const session = getLiveSessionById(core.accessor, sessionId);
      const main = session?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
      if (main === undefined) return undefined;
      const states = main.accessor.get(IAgentStateService);
      if (states.has(planKey) && states.get(planKey).active) return 'plan';
      const permission = main.accessor.get(IAgentPermissionModeService).mode;
      return permission === 'manual' ? DEFAULT_MODE_ID : permission;
    },
    resolvePolicyWarnings: (sessionId) =>
      getLiveSessionById(core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)?.accessor.get(IAgentLoopService).getManagedFallbackWarnings() ?? [],
    resolveTodos: (sessionId) =>
      getLiveSessionById(core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)?.accessor.get(IAgentTodoService).get() ?? [],
    resolveTranscript: async (sessionId) => {
      const wire = getLiveSessionById(core.accessor, sessionId)
        ?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)?.accessor.get(IWireService);
      if (wire === undefined) return undefined;
      const records: WireRecord[] = [];
      for await (const record of wire.readJournal()) records.push(record);
      const { replay } = foldWireRecords(records, fromPersistentWireRecord);
      return replay.flatMap((record) => (record.type === 'message' ? [record.message] : []));
    },
    closeOutdatedSession: async (sessionId) => {
      try {
        getLiveSessionById(core.accessor, sessionId)?.accessor.get(ISessionRunGate).begin();
      } catch (error) {
        if (!isError2(error) || error.code !== ErrorCodes.SESSION_STALE) throw error;
        await closeSessionById(core.accessor, sessionId);
      }
    },
    resolveMediaStore: (sessionId) =>
      getLiveSessionById(core.accessor, sessionId)?.accessor.get(ISessionMediaStore),
    resolveMainAgentBus: (sessionId) => {
      const session = getLiveSessionById(core.accessor, sessionId);
      return session?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)?.accessor.get(IEventBus);
    },
  });
  resolveServer(server);
  void refreshModelCatalog(core, klient);

  let closePromise: Promise<void> | undefined;
  const close = async (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closePromise = (async () => {
      await Promise.race([server.closeAllSessions(), sleep(SESSION_CLOSE_TIMEOUT_MS, undefined, { ref: false })]);
      sessionOverrides?.dispose();
      await klient.close();
      const appendLogStore = core.accessor.get(IAppendLogStore);
      try {
        await appendLogStore.flush();
      } catch {}
      await shutdownApp(core);
    })();
    return closePromise;
  };

  void conn.closed.then(() => {
    void close();
  });

  return { core, klient, conn, close };
}

async function refreshModelCatalog(core: Scope, klient: Klient): Promise<void> {
  try {
    const config = core.accessor.get(IConfigService);
    await config.ready;
    if (!refreshesModelCatalogOnStart(process.env, config.get<ModelCatalogConfig | undefined>(MODEL_CATALOG_SECTION))) return;
    const { failed } = await klient.global.kosong.refreshProviders({ scope: 'all' });
    if (failed.length > 0) log.warn('acp: model catalog refresh completed with failures', { failed });
  } catch (error) {
    log.warn('acp: model catalog refresh failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function inArrivalOrder({ readable, writable }: Stream): Stream {
  type Message = typeof readable extends ReadableStream<infer T> ? T : never;
  const oneAtATime = new TransformStream<Message, Message>({
    transform: async (message, controller) => {
      controller.enqueue(message);
      await setImmediate();
    },
  });
  return { readable: readable.pipeThrough(oneAtATime), writable };
}

export async function runAcpServer(opts: RunAcpServerOptions = {}): Promise<void> {
  redirectConsoleToStderr();
  const input = (opts.input ?? process.stdin) as Readable;
  const output = (opts.output ?? process.stdout) as Writable;
  const stream = ndJsonStream(Writable.toWeb(output), Readable.toWeb(input));
  const server = await runAcpServerWithStream(stream, opts);
  await Promise.race([server.conn.closed, abortedPromise(opts.signal)]);
  await server.close();
}

function abortedPromise(signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal === undefined) return;
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener('abort', () => {
      resolve();
    }, { once: true });
  });
}
