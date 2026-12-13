import { Readable, Writable } from "node:stream";

import {
  ndJsonStream,
  type AgentConnection,
  type Stream,
} from "@agentclientprotocol/sdk";
import {
  bootstrap,
  drainLogCloses,
  drainQueryStoreDisposals,
  drainSessionIndexMirror,
  drainSessionMetadataWrites,
  getLiveSessionById,
  IAgentEnvironmentOverlay,
  IAgentLifecycleService,
  IAgentPermissionModeService,
  IAgentStateService,
  IHostFileSystem,
  ISessionContext,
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
  IImageLimitsService,
  sessionMediaOriginalsDir,
} from "@moonshot-ai/agent-core-v2";
import type { Klient } from "@moonshot-ai/klient";
import { createKlient } from "@moonshot-ai/klient/memory";

import { acpClientFromContext } from "./acp-client";
import { AcpConnection, AcpHostFileSystem, IAcpConnection } from "./acp-fs";
import { AcpEnvironmentOverlay } from "./acp-terminal";
import { log } from "./log";
import { DEFAULT_MODE_ID } from "./modes";
import { AcpServer, type AcpServerOptions, createAcpAgentApp } from "./server";

const ACP_CLIENT_KIND = "acp" satisfies ClientKind;

export interface RunAcpServerOptions extends Omit<
  AcpServerOptions,
  "resolveSessionMode" | "resolveMainAgentBus" | "imageLimits"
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
    process.stderr.write(`${args.map(String).join(" ")}\n`);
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
  const configPath = resolveConfigPath({
    homeDir,
    configPath: opts.configPath,
  });
  const logging = resolveLoggingConfig({ homeDir, env: process.env });
  const { app: core } = bootstrap(
    {
      homeDir,
      configPath,
      env: process.env,
      clientIdentity: {
        productName: opts.agentInfo?.name ?? "kimi-code-acp",
        version: opts.agentInfo?.version ?? "0.0.0",
        platform: "kimi_code_cli",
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
  const sessionOverrides = core.accessor
    .get(ISessionManager)
    .onWillCreateSession?.((event) => {
      event.contributeSeed(
        IHostFileSystem,
        new SyncDescriptor(AcpHostFileSystem),
      );
      event.contributeSeed(
        IAgentEnvironmentOverlay,
        new SyncDescriptor(AcpEnvironmentOverlay),
      );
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
      const main = session?.accessor
        .get(IAgentLifecycleService)
        .handleOf(MAIN_AGENT_ID);
      if (main === undefined) return undefined;
      const states = main.accessor.get(IAgentStateService);
      if (states.has(planKey) && states.get(planKey).active) return "plan";
      const permission = main.accessor.get(IAgentPermissionModeService).mode;
      return permission === "manual" ? DEFAULT_MODE_ID : permission;
    },
    resolveOriginalsDir: (sessionId) => {
      const handle = getLiveSessionById(core.accessor, sessionId);
      return handle === undefined
        ? undefined
        : sessionMediaOriginalsDir(
            handle.accessor.get(ISessionContext).sessionDir,
          );
    },
    imageLimits: core.accessor.get(IImageLimitsService),
    resolveMainAgentBus: (sessionId) => {
      const session = getLiveSessionById(core.accessor, sessionId);
      return session?.accessor
        .get(IAgentLifecycleService)
        .handleOf(MAIN_AGENT_ID)
        ?.accessor.get(IEventBus);
    },
  });
  resolveServer(server);

  let closePromise: Promise<void> | undefined;
  const close = async (): Promise<void> => {
    if (closePromise !== undefined) return closePromise;
    closePromise = (async () => {
      let serverCloseError: unknown;
      try {
        const srv = await serverReady;
        await srv.close();
      } catch (err) {
        serverCloseError = err;
      }
      let cleanupError: unknown;
      try {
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
      } catch (err) {
        cleanupError = err;
      }
      const errorToThrow = cleanupError ?? serverCloseError;
      if (errorToThrow !== undefined) {
        throw errorToThrow instanceof Error
          ? errorToThrow
          : new Error("ACP server teardown failed", { cause: errorToThrow });
      }
    })();
    return closePromise;
  };

  void conn.closed.then(() => {
    void close().catch((err: unknown) => {
      log.error("acp: automatic session teardown failed on connection close", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  });

  return { core, klient, conn, close };
}

export async function runAcpServer(
  opts: RunAcpServerOptions = {},
): Promise<void> {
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
    signal.addEventListener(
      "abort",
      () => {
        resolve();
      },
      { once: true },
    );
  });
}
