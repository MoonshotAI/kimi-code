import { randomUUID } from 'node:crypto';

import {
  startInProcessServer,
  type InMemoryKapClientSocket,
  type InProcessHttpMethod,
  type InProcessKapServer,
  type InProcessServerOptions,
} from '@moonshot-ai/kap-server';
import type { ConversationMessage, ConversationTurn } from '@moonshot-ai/kap-server/protocol/conversation';
import type { InteractionEventMessage, InteractionRespondRequest, InteractionRespondResult } from '@moonshot-ai/kap-server/protocol/interaction';
import type { ConfigResponse } from '@moonshot-ai/kap-server/protocol/rest-config';
import type { MetaResponse } from '@moonshot-ai/kap-server/protocol/rest-meta';
import type { PromptSubmitResult } from '@moonshot-ai/kap-server/protocol/rest-prompt';
import type { ListSessionsFlatResponse, UpdateSessionProfileResponse } from '@moonshot-ai/kap-server/protocol/rest-session';
import type { Session as KapSession } from '@moonshot-ai/kap-server/protocol/session';
import type { AgentFeedMessage } from '@moonshot-ai/kap-server/protocol/ws-agent';
import type { TaskEventMessage, TaskListMessage } from '@moonshot-ai/kap-server/protocol/ws-task';

export const CLI_KAP_ENV = 'KIMI_CLI_KAP';

export function isCliKapEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env[CLI_KAP_ENV]?.trim().toLowerCase();
  return raw === '1' || raw === 'true' || raw === 'yes';
}

export class KapRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'KapRequestError';
  }
}

export type KapWsFrame =
  | ConversationMessage
  | AgentFeedMessage
  | InteractionEventMessage
  | TaskEventMessage
  | TaskListMessage
  | { readonly type: 'response'; readonly request_id: string; readonly code: number; readonly msg?: string }
  | { readonly type: 'session'; readonly change: string; readonly session: KapSession }
  | { readonly type: 'config'; readonly config: ConfigResponse; readonly warnings?: readonly { readonly domain?: string; readonly message: string }[] };

export interface KapModelItem {
  readonly id?: string;
  readonly provider: string;
  readonly model: string;
  readonly display_name?: string;
  readonly max_context_size?: number;
  readonly capabilities?: readonly string[];
  readonly support_efforts?: readonly string[];
  readonly default_effort?: string;
}

export interface KapProviderItem {
  readonly id: string;
  readonly type: string;
  readonly display_name?: string;
  readonly base_url?: string;
  readonly default_model?: string;
  readonly has_api_key?: boolean;
}

export interface KapWorkLocation {
  readonly cwd: string;
  readonly project_root: string;
  readonly is_git_repo: boolean;
  readonly worktree?: {
    readonly root: string;
    readonly name: string;
    readonly repo_root: string;
  };
}

export interface KapWorkspaceTrustInfo {
  readonly trusted: boolean;
  readonly workspace_id: string;
  readonly project_root: string;
}

export class InProcessKapClient {
  private wsSocket: InMemoryKapClientSocket | undefined;
  private readonly wsListeners = new Set<(frame: KapWsFrame) => void>();
  private readonly pendingResponses = new Map<
    string,
    { resolve: (frame: { code: number; msg?: string }) => void; reject: (err: Error) => void }
  >();

  private constructor(private readonly server: InProcessKapServer) {}

  static async start(opts: InProcessServerOptions): Promise<InProcessKapClient> {
    const server = await startInProcessServer(opts);
    return new InProcessKapClient(server);
  }

  get homeDir(): string {
    return this.server.homeDir;
  }

  async request<T>(method: InProcessHttpMethod, path: string, body?: unknown): Promise<T> {
    const envelope = await this.server.request<T>(method, path, body);
    if (envelope.code !== 0) {
      const raw = envelope as unknown as Record<string, unknown>;
      const code = typeof envelope.code === 'number' ? envelope.code : Number(raw['statusCode'] ?? 50000);
      const msg =
        (typeof envelope.msg === 'string' && envelope.msg.length > 0 ? envelope.msg : undefined) ??
        (typeof raw['message'] === 'string' ? raw['message'] : undefined) ??
        `KAP error ${String(code)} on ${method} ${path}`;
      const details = 'details' in envelope ? (envelope as { details?: unknown }).details : undefined;
      throw new KapRequestError(code, msg, details);
    }
    return envelope.data as T;
  }

  private ensureWs(): InMemoryKapClientSocket {
    if (this.wsSocket !== undefined) return this.wsSocket;
    const socket = this.server.connectWs();
    socket.onMessage((raw) => {
      if (typeof raw !== 'object' || raw === null || !('type' in raw)) return;
      const frame = raw as KapWsFrame;
      if (frame.type === 'response' && 'request_id' in frame && typeof frame.request_id === 'string') {
        const pending = this.pendingResponses.get(frame.request_id);
        if (pending !== undefined) {
          this.pendingResponses.delete(frame.request_id);
          pending.resolve({
            code: Number((frame as { code?: unknown }).code ?? 0),
            msg: typeof (frame as { msg?: unknown }).msg === 'string' ? (frame as { msg: string }).msg : undefined,
          });
        }
      }
      for (const listener of Array.from(this.wsListeners)) {
        try {
          listener(frame);
        } catch {}
      }
    });
    socket.onClose((_code, reason) => {
      for (const pending of this.pendingResponses.values()) {
        pending.reject(new Error(`KAP WebSocket closed: ${reason}`));
      }
      this.pendingResponses.clear();
      if (this.wsSocket === socket) this.wsSocket = undefined;
    });
    this.wsSocket = socket;
    return socket;
  }

  onWsFrame(listener: (frame: KapWsFrame) => void): () => void {
    this.ensureWs();
    this.wsListeners.add(listener);
    return () => {
      this.wsListeners.delete(listener);
    };
  }

  async subscribeSession(sessionId: string, agentIds: readonly string[] = ['main']): Promise<void> {
    const socket = this.ensureWs();
    const requestId = `sub_${randomUUID().slice(0, 12)}`;
    const responsePromise = new Promise<{ code: number; msg?: string }>((resolve, reject) => {
      this.pendingResponses.set(requestId, { resolve, reject });
    });
    socket.send({
      type: 'subscribe',
      request_id: requestId,
      session_id: sessionId,
      agent_ids: [...agentIds],
    });
    const res = await responsePromise;
    if (res.code !== 0) {
      throw new KapRequestError(res.code, res.msg ?? `subscribe failed (${res.code})`);
    }
  }

  async unsubscribeSession(sessionId: string): Promise<void> {
    if (this.wsSocket === undefined) return;
    const requestId = `unsub_${randomUUID().slice(0, 12)}`;
    const responsePromise = new Promise<{ code: number; msg?: string }>((resolve, reject) => {
      this.pendingResponses.set(requestId, { resolve, reject });
    });
    this.wsSocket.send({
      type: 'unsubscribe',
      request_id: requestId,
      session_id: sessionId,
    });
    await responsePromise.catch(() => {});
  }

  getMeta(): Promise<MetaResponse> {
    return this.request<MetaResponse>('GET', '/api/v1/meta');
  }

  getConfig(): Promise<ConfigResponse> {
    return this.request<ConfigResponse>('GET', '/api/v1/config');
  }

  listModels(): Promise<{ items: KapModelItem[] }> {
    return this.request<{ items: KapModelItem[] }>('GET', '/api/v1/models');
  }

  listProviders(): Promise<{ items: KapProviderItem[] }> {
    return this.request<{ items: KapProviderItem[] }>('GET', '/api/v1/providers');
  }

  resolveWorkLocation(cwd: string): Promise<KapWorkLocation> {
    return this.request<KapWorkLocation>('POST', '/api/v1/workspaces:resolve-location', { cwd });
  }

  getWorkspaceTrustInfo(cwd: string): Promise<KapWorkspaceTrustInfo> {
    return this.request<KapWorkspaceTrustInfo>('POST', '/api/v1/workspaces:trust-info', { cwd });
  }

  trustWorkspace(workspaceId: string): Promise<{ trusted: boolean }> {
    return this.request<{ trusted: boolean }>('POST', `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/trust`);
  }

  createSession(body: {
    readonly workspace_root: string;
    readonly additional_dirs?: readonly string[];
    readonly agent_config?: {
      readonly profile?: string;
      readonly model?: string;
      readonly thinking?: string;
      readonly permission_mode?: 'manual' | 'yolo' | 'auto';
      readonly plan_mode?: boolean;
      readonly goal_objective?: string;
      readonly goal_control?: 'pause' | 'resume' | 'cancel' | 'edit';
    };
  }): Promise<KapSession> {
    return this.request<KapSession>('POST', '/api/v1/sessions', body);
  }

  getSession(sessionId: string): Promise<KapSession> {
    return this.request<KapSession>('GET', `/api/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  listSessions(params: {
    readonly cwd?: string;
    readonly page_size?: number;
    readonly has_prompt?: boolean;
    readonly query?: string;
  } = {}): Promise<ListSessionsFlatResponse> {
    const sp = new URLSearchParams();
    if (params.cwd !== undefined) sp.set('cwd', params.cwd);
    if (params.page_size !== undefined) sp.set('page_size', String(params.page_size));
    if (params.has_prompt !== undefined) sp.set('has_prompt', String(params.has_prompt));
    if (params.query !== undefined) sp.set('query', params.query);
    const qs = sp.toString();
    return this.request<ListSessionsFlatResponse>('GET', `/api/v1/sessions${qs ? `?${qs}` : ''}`);
  }

  updateSessionProfile(
    sessionId: string,
    body: {
      readonly title?: string;
      readonly agent_config?: {
        readonly model?: string;
        readonly thinking?: string;
        readonly permission_mode?: 'manual' | 'yolo' | 'auto';
        readonly plan_mode?: boolean;
        readonly goal_objective?: string;
        readonly goal_control?: 'pause' | 'resume' | 'cancel' | 'edit';
      };
    },
  ): Promise<UpdateSessionProfileResponse> {
    return this.request<UpdateSessionProfileResponse>(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/profile`,
      body,
    );
  }

  getSessionWarnings(sessionId: string): Promise<{ warnings: Array<{ code: string; message: string; severity: string }> }> {
    return this.request('GET', `/api/v1/sessions/${encodeURIComponent(sessionId)}/warnings`);
  }

  getTurns(sessionId: string, agentId = 'main', pageSize = 50): Promise<{ turns: ConversationTurn[]; has_more: boolean }> {
    return this.request(
      'GET',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(agentId)}/turns?page_size=${pageSize}`,
    );
  }

  submitPrompt(
    sessionId: string,
    promptId: string,
    body: {
      readonly content: readonly { readonly type: 'text'; readonly text: string }[];
      readonly delivery?: 'queue' | 'steer';
      readonly model?: string;
      readonly permission_mode?: 'manual' | 'yolo' | 'auto';
    },
  ): Promise<PromptSubmitResult> {
    return this.request<PromptSubmitResult>(
      'PUT',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/prompts/${encodeURIComponent(promptId)}`,
      body,
    );
  }

  steerQueued(sessionId: string, promptIds: readonly string[]): Promise<{ steered: true; prompt_ids: string[] }> {
    return this.request(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/prompts:steer`,
      { prompt_ids: [...promptIds] },
    );
  }

  abortQueuedPrompt(sessionId: string, promptId: string, agentId = 'main'): Promise<{ aborted?: boolean }> {
    return this.request(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/agents/${encodeURIComponent(agentId)}/queue/${encodeURIComponent(promptId)}:abort`,
      {},
    );
  }

  cancelSession(sessionId: string, includeBackground = false): Promise<{ cancelled: boolean }> {
    return this.request(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}:cancel`,
      { include_background: includeBackground },
    );
  }

  waitSession(sessionId: string, timeoutMs = 15_000): Promise<{ session: KapSession; timed_out: boolean }> {
    return this.request(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}:wait`,
      { timeout_ms: timeoutMs },
    );
  }

  respondInteraction(
    sessionId: string,
    interactionId: string,
    body: InteractionRespondRequest,
  ): Promise<InteractionRespondResult> {
    return this.request<InteractionRespondResult>(
      'POST',
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/interactions/${encodeURIComponent(interactionId)}`,
      body,
    );
  }

  async close(): Promise<void> {
    this.wsSocket?.close(1000, 'client closed');
    this.wsSocket = undefined;
    this.wsListeners.clear();
    await this.server.close();
  }
}
