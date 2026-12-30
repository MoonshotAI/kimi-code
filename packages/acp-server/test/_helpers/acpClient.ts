import { PassThrough, Readable, Writable } from 'node:stream';

import { ndJsonStream, RequestError } from '@agentclientprotocol/sdk';

import { runAcpServerWithStream, type RunningAcpServer, type RunAcpServerOptions } from '../../src/start';

interface RpcMessage {
  readonly id?: number;
  readonly method?: string;
  readonly result?: unknown;
  readonly error?: unknown;
  readonly params?: unknown;
}

interface Activation {
  readonly method: string;
  readonly sessionId: string;
  readonly from: number;
}

export type RequestHandler = (params: unknown) => unknown | Promise<unknown>;

export interface TestClient {
  send(method: string, params?: unknown): Promise<unknown>;
  notify(method: string, params?: unknown): void;
  inOneWrite<T>(send: () => T): T;
  cancelRequest(method: string): void;
  readonly received: readonly RpcMessage[];
  sessionUpdates(): readonly RpcMessage[];
  waitForSessionUpdate(sessionUpdate: string, timeoutMs?: number): Promise<RpcMessage>;
  waitForLoadCommands(): Promise<void>;
  onRequest(method: string, handler: RequestHandler): void;
  readonly server: RunningAcpServer;
  disconnect(): Promise<void>;
  close(): Promise<void>;
}

export async function createTestClient(opts: {
  homeDir: string;
  disableAuth?: boolean;
  extraSeeds?: RunAcpServerOptions['extraSeeds'];
  slashCommands?: RunAcpServerOptions['slashCommands'];
  skillDirs?: RunAcpServerOptions['skillDirs'];
  agentFiles?: RunAcpServerOptions['agentFiles'];
  agentProfile?: RunAcpServerOptions['agentProfile'];
}): Promise<TestClient> {
  const toAgent = new PassThrough();
  const toClient = new PassThrough();
  const stream = ndJsonStream(Writable.toWeb(toClient), Readable.toWeb(toAgent));
  const server = await runAcpServerWithStream(stream, {
    homeDir: opts.homeDir,
    disableAuth: opts.disableAuth ?? true,
    extraSeeds: opts.extraSeeds,
    slashCommands: opts.slashCommands,
    skillDirs: opts.skillDirs,
    agentFiles: opts.agentFiles,
    agentProfile: opts.agentProfile,
  });

  let joined: string[] | undefined;
  const write = (line: string): void => {
    if (joined === undefined) toAgent.write(line);
    else joined.push(line);
  };

  function inOneWrite<T>(sendAll: () => T): T {
    joined = [];
    const answers = sendAll();
    toAgent.write(joined.join(''));
    joined = undefined;
    return answers;
  }

  let nextId = 1;
  const pending = new Map<
    number,
    { method: string; params: unknown; resolve: (value: unknown) => void; reject: (reason: unknown) => void }
  >();
  const requestHandlers = new Map<string, RequestHandler>();
  const received: RpcMessage[] = [];
  const activations = new Map<string, Activation>();
  const waiters = new Set<(msg: RpcMessage) => void>();
  let buffer = '';

  async function handleIncomingRequest(
    id: number,
    method: string,
    params: unknown,
  ): Promise<void> {
    const handler = requestHandlers.get(method);
    try {
      if (handler === undefined) {
        throw new Error(`TestClient: no handler registered for agent request '${method}'`);
      }
      const result = await handler(params);
      toAgent.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
    } catch (error) {
      const response = error instanceof RequestError
        ? error.toErrorResponse()
        : { code: -32603, message: error instanceof Error ? error.message : String(error) };
      toAgent.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: response })}\n`);
    }
  }

  function dispatch(msg: RpcMessage): void {
    received.push(msg);
    if (msg.id !== undefined && msg.method !== undefined) {
      void handleIncomingRequest(msg.id, msg.method, msg.params);
      return;
    }
    if (msg.id === undefined && msg.method === 'session/update') {
      for (const notifyWaiter of waiters) notifyWaiter(msg);
      return;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const entry = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error !== undefined) {
        entry.reject(new Error(JSON.stringify(msg.error)));
        return;
      }
      recordActivation(entry.method, entry.params, msg.result);
      entry.resolve(msg.result);
    }
  }

  const reader = (async (): Promise<void> => {
    for await (const chunk of toClient) {
      buffer += (chunk as Buffer).toString('utf8');
      let idx: number;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (line.trim().length === 0) continue;
        dispatch(JSON.parse(line) as RpcMessage);
      }
    }
  })();

  function recordActivation(method: string, params: unknown, result: unknown): void {
    const source = method === 'session/new' || method === 'session/fork' ? result : params;
    const sessionId = (source as { sessionId?: string } | undefined)?.sessionId;
    if (sessionId === undefined) return;

    if (method === 'session/close' || method === 'session/delete') {
      activations.delete(sessionId);
    } else if (['session/new', 'session/fork', 'session/load', 'session/resume'].includes(method)) {
      activations.delete(sessionId);
      activations.set(sessionId, { method, sessionId, from: received.length });
    }
  }

  function send(method: string, params?: unknown): Promise<unknown> {
    const id = nextId++;
    const request = { jsonrpc: '2.0', id, method, params: params ?? {} };
    return new Promise((resolve, reject) => {
      pending.set(id, { method, params, resolve, reject });
      write(`${JSON.stringify(request)}\n`);
    });
  }

  function notify(method: string, params?: unknown): void {
    const notification = { jsonrpc: '2.0', method, params: params ?? {} };
    write(`${JSON.stringify(notification)}\n`);
  }

  function cancelRequest(method: string): void {
    const running = [...pending].findLast(([, request]) => request.method === method);
    if (running === undefined) throw new Error(`TestClient: no ${method} request is running`);
    notify('$/cancel_request', { requestId: running[0] });
  }

  function sessionUpdates(): readonly RpcMessage[] {
    return received.filter((m) => m.method === 'session/update');
  }

  function waitForSessionUpdate(
    sessionUpdate: string,
    timeoutMs = 5_000,
    activation = sessionUpdate === 'available_commands_update' ? [...activations.values()].at(-1) : undefined,
  ): Promise<RpcMessage> {
    function matches(msg: RpcMessage): boolean {
      if (msg.id !== undefined || msg.method !== 'session/update') return false;
      const params = msg.params as { sessionId?: string; update?: { sessionUpdate?: string } } | undefined;
      return params?.update?.sessionUpdate === sessionUpdate
        && (activation === undefined || params.sessionId === activation.sessionId);
    }

    const from = activation?.from ?? (sessionUpdate === 'available_commands_update' ? received.length : 0);
    const existing = received.find((msg, index) => index >= from && matches(msg));
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      function check(msg: RpcMessage): void {
        if (!matches(msg)) return;
        waiters.delete(check);
        clearTimeout(timer);
        resolve(msg);
      }
      const timer = setTimeout(() => {
        waiters.delete(check);
        const scope = activation ? ` after ${activation.method} for ${activation.sessionId}` : '';
        reject(new Error(`timed out waiting for session/update '${sessionUpdate}'${scope}`));
      }, timeoutMs);
      waiters.add(check);
    });
  }

  async function waitForLoadCommands(): Promise<void> {
    const loads = [...activations.values()].filter(({ method }) => method === 'session/load');
    await Promise.all(loads.map((load) => waitForSessionUpdate('available_commands_update', undefined, load)));
  }

  async function close(): Promise<void> {
    await server.close();
    toAgent.end();
    toClient.end();
    await reader;
  }

  async function disconnect(): Promise<void> {
    toAgent.end();
    await server.conn.closed;
    await close();
  }

  function onRequest(method: string, handler: RequestHandler): void {
    requestHandlers.set(method, handler);
  }

  return { send, notify, inOneWrite, cancelRequest, received, sessionUpdates, waitForSessionUpdate, waitForLoadCommands, onRequest, server, disconnect, close };
}
