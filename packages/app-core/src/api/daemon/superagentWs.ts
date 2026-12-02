import type { CredentialStore } from '../../contracts';
import type {
  AppSuperAgentAttentionEvent,
  AppSuperAgentSnapshot,
  SuperAgentSocketConnection,
  SuperAgentSocketHandlers,
} from '../types';

const WS_BEARER_PROTOCOL_PREFIX = 'kimi-code.bearer.';
const HEARTBEAT_INTERVAL_MS = 10_000;
const RECONNECT_BASE_DELAY_MS = 1_000;
const RECONNECT_MAX_DELAY_MS = 30_000;

export interface SuperAgentSocketOptions {
  wsUrl: string;
  handlers: SuperAgentSocketHandlers;
  credentialStore?: CredentialStore;
}

interface RawSuperAgentFrame {
  type?: unknown;
  data?: unknown;
  code?: unknown;
}

export class SuperAgentSocket implements SuperAgentSocketConnection {
  private ws: WebSocket | null = null;
  private closed = false;
  private reconnectAttempts = 0;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly opts: SuperAgentSocketOptions) {}

  connect(): void {
    if (this.closed || this.ws !== null || typeof WebSocket === 'undefined') return;
    const token = this.opts.credentialStore?.getToken();
    const protocols = token !== undefined ? [`${WS_BEARER_PROTOCOL_PREFIX}${token}`] : undefined;
    const ws = new WebSocket(this.opts.wsUrl, protocols);
    this.ws = ws;

    ws.onopen = () => {
      this.reconnectAttempts = 0;
      this.startHeartbeat();
    };

    ws.onmessage = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(event.data)) as RawSuperAgentFrame;
        if (parsed.type === 'superagent.snapshot' && parsed.data !== undefined) {
          this.opts.handlers.onSnapshot?.(parsed.data as AppSuperAgentSnapshot);
          return;
        }
        if (parsed.type === 'superagent.attention' && parsed.data !== undefined) {
          this.opts.handlers.onAttention?.(parsed.data as AppSuperAgentAttentionEvent);
          return;
        }
        if (parsed.type === 'superagent.unavailable') {
          const code = typeof parsed.code === 'number' ? parsed.code : 40423;
          this.closed = true;
          this.opts.handlers.onUnavailable?.(code);
          this.closeSocket();
        }
      } catch (error) {
        this.opts.handlers.onError?.(error);
      }
    };

    ws.onerror = (error) => {
      this.opts.handlers.onError?.(error);
    };

    ws.onclose = () => {
      this.stopHeartbeat();
      if (this.ws === ws) this.ws = null;
      if (!this.closed) this.scheduleReconnect();
    };
  }

  close(): void {
    this.closed = true;
    this.stopHeartbeat();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeSocket();
  }

  private closeSocket(): void {
    const ws = this.ws;
    this.ws = null;
    if (ws !== null && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      try {
        ws.close();
      } catch {}
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.ws?.readyState !== WebSocket.OPEN) return;
      try {
        this.ws.send(JSON.stringify({ type: 'ping' }));
      } catch {}
    }, HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return;
    const delay = Math.min(
      RECONNECT_MAX_DELAY_MS,
      RECONNECT_BASE_DELAY_MS * Math.pow(2, this.reconnectAttempts),
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}
