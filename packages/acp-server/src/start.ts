import { Readable, Writable } from 'node:stream';

import { ndJsonStream, type AgentConnection, type Stream } from '@agentclientprotocol/sdk';
import {
  bootstrap,
  drainLogCloses,
  drainQueryStoreDisposals,
  drainSessionIndexMirror,
  drainSessionMetadataWrites,
  getLiveSessionById,
  IAgentEnvironmentOverlay,
  IAgentLifecycleService,
  IAgentLoopService,
  IAgentPermissionModeService,
  IAgentStateService,
  IHostFileSystem,
  ISessionManager,
  IAppendLogStore,
  IEventBus,
  IFlagService,
  ISessionIndexMirror,
  SyncDescriptor,
  logSeed,
  MAIN_AGENT_ID,
  planKey,
  resolveConfigPath,
  resolveKimiHome,
  resolveLoggingConfig,
  type ClientKind,
  type Scope,
  type ScopeSeed,
  ISessionMediaStore,
} from '@moonshot-ai/agent-core-v2';
import type { Message } from '@moonshot-ai/core/llm/message';
import type { Klient } from '@moonshot-ai/klient';
import { createKlient } from '@moonshot-ai/klient/memory';

import { acpClientFromContext } from './acp-client';
import { AcpConnection, AcpHostFileSystem, IAcpConnection } from './acp-fs';
import { AcpEnvironmentOverlay } from './acp-terminal';
import { DEFAULT_MODE_ID } from './modes';
import { AcpServer, type AcpServerOptions, createAcpAgentApp } from './server';
import { type AgentStartedTurnSeed, isAgentStartedOrigin } from './session';

const ACP_CLIENT_KIND = 'acp' satisfies ClientKind;

export interface RunAcpServerOptions extends Omit<
  AcpServerOptions,
  'resolveSessionMode' | 'resolveMainAgentBus' | 'resolveMediaStore' | 'resolveMainAgentActiveTurn'
> {
  readonly homeDir?: string;
  readonly configPath?: string;
  readonly input?: NodeJS.ReadableStream;
  readonly output?: NodeJS.WritableStream;
  readonly extraSeeds?: ScopeSeed;
  readonly signal?: AbortSignal;
}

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
  const conn = app.connect(stream);
  const client = acpClientFromContext(conn.client);
  acpConnection.bind(client);
  const server = new AcpServer(client, klient, acpConnection, {
    agentInfo: opts.agentInfo,
    disableAuth: opts.disableAuth,
    terminalAuthEnv: opts.terminalAuthEnv,
    terminalAuthLegacyCommand: opts.terminalAuthLegacyCommand,
    slashCommands: opts.slashCommands,
    resolveSessionMode: (sessionId) => {
      const session = getLiveSessionById(core.accessor, sessionId);
      const main = session?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID);
      if (main === undefined) return undefined;
      const states = main.accessor.get(IAgentStateService);
      if (states.has(planKey) && states.get(planKey).active) return 'plan';
      const permission = main.accessor.get(IAgentPermissionModeService).mode;
      return permission === 'manual' ? DEFAULT_MODE_ID : permission;
    },
    resolveMediaStore: (sessionId) =>
      getLiveSessionById(core.accessor, sessionId)?.accessor.get(ISessionMediaStore),
    resolveMainAgentBus: (sessionId) => {
      const session = getLiveSessionById(core.accessor, sessionId);
      return session?.accessor.get(IAgentLifecycleService).handleOf(MAIN_AGENT_ID)?.accessor.get(IEventBus);
    },
    resolveMainAgentActiveTurn: (sessionId) => {
      const session = getLiveSessionById(core.accessor, sessionId);
      const loop = session?.accessor
        .get(IAgentLifecycleService)
        .handleOf(MAIN_AGENT_ID)
        ?.accessor.get(IAgentLoopService);
      const snapshot = loop?.snapshot();
      const turnId = snapshot?.activeTurnId;
      if (loop === undefined || snapshot === undefined || turnId === undefined) return undefined;
      const promptId = snapshot.activePromptId ?? snapshot.pendingPromptId;
      const origin = promptId !== undefined
        ? loop.promptSnapshot(promptId)?.message.origin
        : undefined;
      if (!isAgentStartedOrigin(origin)) return undefined;
      return {
        turnId,
        toolCalls: seedActiveToolCalls(loop, snapshot.turn?.activeToolCalls ?? []),
      };
    },
  });
  resolveServer(server);

  let closePromise: Promise<void> | undefined;
  const close = async (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closePromise = (async () => {
      sessionOverrides?.dispose();
      await klient.close();
      const appendLogStore = core.accessor.get(IAppendLogStore);
      try {
        await appendLogStore.flush();
      } catch {}
      await drainSessionMetadataWrites();
      await core.accessor.get(ISessionIndexMirror).drain();
      core.dispose();
      await core.instantiation.disposeAsync();
      await appendLogStore.drainRetirements();
      await drainSessionIndexMirror();
      await drainQueryStoreDisposals();
      await drainSessionMetadataWrites();
      await drainLogCloses();
    })();
    return closePromise;
  };

  void conn.closed.then(() => {
    void close();
  });

  return { core, klient, conn, close };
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

function seedActiveToolCalls(
  loop: IAgentLoopService,
  toolCalls: NonNullable<AgentStartedTurnSeed['toolCalls']>,
): NonNullable<AgentStartedTurnSeed['toolCalls']> {
  const unresolved = new Set(
    toolCalls.filter((call) => call.name === 'Bash').map((call) => call.toolCallId),
  );
  if (unresolved.size === 0) return toolCalls;
  const commands = new Map<string, string>();
  const messages = loop.rawHistory();
  for (let index = messages.length - 1; index >= 0 && unresolved.size > 0; index -= 1) {
    const message: Message = messages[index]!;
    if (message.role !== 'assistant') continue;
    for (const toolCall of message.toolCalls) {
      if (!unresolved.delete(toolCall.id)) continue;
      const command = bashCommandFromArguments(toolCall.arguments);
      if (command !== undefined) commands.set(toolCall.id, command);
    }
  }
  return toolCalls.map((call) => {
    const command = commands.get(call.toolCallId);
    return command === undefined ? call : { ...call, command };
  });
}

function bashCommandFromArguments(rawArguments: string | null): string | undefined {
  if (rawArguments === null || rawArguments.length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(rawArguments);
    if (typeof parsed !== 'object' || parsed === null || !('command' in parsed)) return undefined;
    return typeof parsed.command === 'string' ? parsed.command : undefined;
  } catch {
    return undefined;
  }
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
