import { randomUUID } from 'node:crypto';

import {
  type ContentPart,
  type IDisposable,
  IEventService,
  IExternalHooksRunnerService,
  IPluginRuntimeToolService,
  type PluginModesChangedPayload,
  type PluginRuntimeToolResult,
  type Scope,
} from '@moonshot-ai/agent-core-v2';

import { ErrorCode } from '../../../protocol/error-codes';
import {
  type PluginHookInvokeMessage,
  pluginHookRegisterMessageSchema,
  pluginHookResultMessageSchema,
  pluginHookUnregisterMessageSchema,
  type PluginModesChangedMessage,
  type PluginToolCallMessage,
  pluginToolRegisterMessageSchema,
  pluginToolResultMessageSchema,
  pluginToolUnregisterMessageSchema,
} from '../../../protocol/ws-plugin';
import { mapError } from '../../errors';

export const PLUGIN_WS_COMMAND_TYPES: ReadonlySet<string> = new Set([
  'plugin.tool.register',
  'plugin.tool.unregister',
  'plugin.hook.register',
  'plugin.hook.unregister',
]);

export const PLUGIN_WS_REPLY_TYPES: ReadonlySet<string> = new Set([
  'plugin.tool.result',
  'plugin.hook.result',
]);

interface PendingToolCall {
  readonly resolve: (result: PluginRuntimeToolResult) => void;
  readonly reject: (error: Error) => void;
  readonly cleanup: () => void;
}

interface PendingHookCall {
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly cleanup: () => void;
}

export interface PluginWsBridgeSink {
  respond(requestId: string, code: number, msg?: string): void;
  sendFrame(frame: PluginToolCallMessage | PluginHookInvokeMessage | PluginModesChangedMessage): void;
}

export class PluginWsBridge {
  private disposed = false;
  private readonly pendingToolCalls = new Map<string, PendingToolCall>();
  private readonly pendingHookCalls = new Map<string, PendingHookCall>();
  private readonly eventSubscription: IDisposable;

  constructor(
    private readonly connectionId: string,
    private readonly core: Scope,
    private readonly sink: PluginWsBridgeSink,
  ) {
    this.eventSubscription = this.core.accessor.get(IEventService).subscribe((event) => {
      if (this.disposed || event.type !== 'event.plugin.modes_changed') return;
      const payload = (event as { readonly payload?: PluginModesChangedPayload }).payload;
      if (payload === undefined || typeof payload.sessionId !== 'string') return;
      this.sink.sendFrame({
        type: 'plugin.modes_changed',
        session_id: payload.sessionId,
        plugin_modes: [...payload.pluginModes],
      });
    });
  }

  async handleCommand(requestId: string, rawFrame: unknown): Promise<void> {
    if (this.disposed) return;
    const type =
      typeof rawFrame === 'object' && rawFrame !== null
        ? (rawFrame as { type?: unknown }).type
        : undefined;

    try {
      switch (type) {
        case 'plugin.tool.register': {
          const parsed = pluginToolRegisterMessageSchema.safeParse(rawFrame);
          if (!parsed.success) {
            this.sink.respond(
              requestId,
              ErrorCode.VALIDATION_FAILED,
              'invalid plugin.tool.register message',
            );
            return;
          }
          const runtimeTools = this.core.accessor.get(IPluginRuntimeToolService);
          await runtimeTools.registerTool({
            connectionId: this.connectionId,
            pluginId: parsed.data.plugin_id,
            sessionId: parsed.data.session_id,
            name: parsed.data.name,
            overwrite: parsed.data.overwrite,
            disclosure: parsed.data.disclosure,
            description: parsed.data.description,
            parameters: parsed.data.parameters,
            hasPresent: parsed.data.has_present,
            hasTitle: parsed.data.has_title,
            ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
            ...(parsed.data.title_template !== undefined
              ? { titleTemplate: parsed.data.title_template }
              : {}),
            execute: (req, signal) => this.invokeClientTool(req, signal),
          });
          this.sink.respond(requestId, ErrorCode.SUCCESS);
          return;
        }
        case 'plugin.tool.unregister': {
          const parsed = pluginToolUnregisterMessageSchema.safeParse(rawFrame);
          if (!parsed.success) {
            this.sink.respond(
              requestId,
              ErrorCode.VALIDATION_FAILED,
              'invalid plugin.tool.unregister message',
            );
            return;
          }
          const runtimeTools = this.core.accessor.get(IPluginRuntimeToolService);
          runtimeTools.unregisterTool({
            connectionId: this.connectionId,
            pluginId: parsed.data.plugin_id,
            sessionId: parsed.data.session_id,
            name: parsed.data.name,
          });
          this.sink.respond(requestId, ErrorCode.SUCCESS);
          return;
        }
        case 'plugin.hook.register': {
          const parsed = pluginHookRegisterMessageSchema.safeParse(rawFrame);
          if (!parsed.success) {
            this.sink.respond(
              requestId,
              ErrorCode.VALIDATION_FAILED,
              'invalid plugin.hook.register message',
            );
            return;
          }
          const hooksRunner = this.core.accessor.get(IExternalHooksRunnerService);
          if (hooksRunner.registerRuntimeHook === undefined) {
            this.sink.respond(
              requestId,
              ErrorCode.INTERNAL_ERROR,
              'runtime hooks are not supported on this host',
            );
            return;
          }
          await hooksRunner.registerRuntimeHook({
            id: `${this.connectionId}:${parsed.data.hook_id}`,
            pluginId: parsed.data.plugin_id,
            connectionId: this.connectionId,
            sessionId: parsed.data.session_id,
            event: parsed.data.event,
            matcher: parsed.data.matcher,
            invoke: (inputData, signal) =>
              this.invokeClientHook({
                hookId: parsed.data.hook_id,
                pluginId: parsed.data.plugin_id,
                event: parsed.data.event,
                sessionId:
                  typeof inputData['session_id'] === 'string' && inputData['session_id'].length > 0
                    ? inputData['session_id']
                    : parsed.data.session_id,
                payload: inputData,
                signal,
              }),
          });
          this.sink.respond(requestId, ErrorCode.SUCCESS);
          return;
        }
        case 'plugin.hook.unregister': {
          const parsed = pluginHookUnregisterMessageSchema.safeParse(rawFrame);
          if (!parsed.success) {
            this.sink.respond(
              requestId,
              ErrorCode.VALIDATION_FAILED,
              'invalid plugin.hook.unregister message',
            );
            return;
          }
          const hooksRunner = this.core.accessor.get(IExternalHooksRunnerService);
          hooksRunner.unregisterRuntimeHook?.(
            `${this.connectionId}:${parsed.data.hook_id}`,
            this.connectionId,
          );
          this.sink.respond(requestId, ErrorCode.SUCCESS);
          return;
        }
        default: {
          this.sink.respond(requestId, ErrorCode.VALIDATION_FAILED, 'unsupported plugin command');
        }
      }
    } catch (error) {
      const mapped = mapError(error, requestId);
      this.sink.respond(requestId, mapped.code, mapped.msg);
    }
  }

  handleReply(rawFrame: unknown): void {
    if (this.disposed) return;
    const type =
      typeof rawFrame === 'object' && rawFrame !== null
        ? (rawFrame as { type?: unknown }).type
        : undefined;

    if (type === 'plugin.tool.result') {
      const parsed = pluginToolResultMessageSchema.safeParse(rawFrame);
      if (!parsed.success) return;
      const pending = this.pendingToolCalls.get(parsed.data.call_id);
      if (pending === undefined) return;
      this.pendingToolCalls.delete(parsed.data.call_id);
      pending.cleanup();
      pending.resolve(toExecutableToolResult(parsed.data));
      return;
    }

    if (type === 'plugin.hook.result') {
      const parsed = pluginHookResultMessageSchema.safeParse(rawFrame);
      if (!parsed.success) return;
      const pending = this.pendingHookCalls.get(parsed.data.call_id);
      if (pending === undefined) return;
      this.pendingHookCalls.delete(parsed.data.call_id);
      pending.cleanup();
      if (parsed.data.error !== undefined) {
        pending.reject(new Error(parsed.data.error));
      } else {
        pending.resolve(parsed.data.result ?? undefined);
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.eventSubscription.dispose();

    for (const [callId, pending] of this.pendingToolCalls) {
      this.pendingToolCalls.delete(callId);
      pending.cleanup();
      pending.reject(new Error('Plugin sandbox WebSocket connection closed during tool execution'));
    }

    for (const [callId, pending] of this.pendingHookCalls) {
      this.pendingHookCalls.delete(callId);
      pending.cleanup();
      pending.reject(new Error('Plugin hook aborted due to WebSocket disconnect'));
    }

    try {
      this.core.accessor.get(IPluginRuntimeToolService).unregisterConnectionTools(this.connectionId);
    } catch {}

    try {
      this.core.accessor
        .get(IExternalHooksRunnerService)
        .unregisterConnectionHooks?.(this.connectionId);
    } catch {}
  }

  private invokeClientTool(
    req: {
      readonly callId: string;
      readonly pluginId: string;
      readonly toolName: string;
      readonly args: Record<string, unknown>;
      readonly sessionId: string;
      readonly agentId: string;
    },
    signal: AbortSignal,
  ): Promise<PluginRuntimeToolResult> {
    if (this.disposed) {
      return Promise.resolve({
        output: `Plugin "${req.pluginId}" sandbox is disconnected.`,
        isError: true,
      });
    }
    const callId = `${req.callId}_${randomUUID()}`;
    return new Promise<PluginRuntimeToolResult>((resolve, reject) => {
      const onAbort = (): void => {
        if (!this.pendingToolCalls.delete(callId)) return;
        const reason: unknown = signal.reason;
        reject(
          reason instanceof Error
            ? reason
            : new Error(typeof reason === 'string' ? reason : 'Plugin tool call aborted'),
        );
      };
      const cleanup = (): void => {
        signal.removeEventListener('abort', onAbort);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) {
        cleanup();
        onAbort();
        return;
      }
      this.pendingToolCalls.set(callId, { resolve, reject, cleanup });
      this.sink.sendFrame({
        type: 'plugin.tool.call',
        call_id: callId,
        plugin_id: req.pluginId,
        tool_name: req.toolName,
        args: req.args,
        session_id: req.sessionId,
        agent_id: req.agentId,
      });
    });
  }

  private invokeClientHook(req: {
    readonly hookId: string;
    readonly pluginId: string;
    readonly event: PluginHookInvokeMessage['event'];
    readonly sessionId?: string;
    readonly payload: Record<string, unknown>;
    readonly signal: AbortSignal;
  }): Promise<unknown> {
    if (this.disposed) {
      return Promise.resolve(undefined);
    }
    const callId = `phook_${randomUUID()}`;
    return new Promise<unknown>((resolve, reject) => {
      const onAbort = (): void => {
        if (!this.pendingHookCalls.delete(callId)) return;
        reject(new Error('Plugin hook aborted'));
      };
      const cleanup = (): void => {
        req.signal.removeEventListener('abort', onAbort);
      };
      req.signal.addEventListener('abort', onAbort, { once: true });
      if (req.signal.aborted) {
        cleanup();
        reject(new Error('Plugin hook aborted'));
        return;
      }
      this.pendingHookCalls.set(callId, { resolve, reject, cleanup });
      this.sink.sendFrame({
        type: 'plugin.hook.invoke',
        call_id: callId,
        hook_id: req.hookId,
        plugin_id: req.pluginId,
        event: req.event,
        session_id: req.sessionId,
        payload: req.payload,
      });
    });
  }
}

function toExecutableToolResult(frame: {
  readonly output?: string | Array<Record<string, unknown>>;
  readonly result?: unknown;
  readonly is_error?: boolean;
  readonly error?: string;
}): PluginRuntimeToolResult {
  if (frame.error !== undefined) {
    return { output: frame.error, isError: true };
  }
  const isError = frame.is_error === true;
  if (frame.output !== undefined) {
    const output =
      typeof frame.output === 'string'
        ? frame.output
        : (frame.output as unknown as ContentPart[]);
    return isError ? { output, isError: true } : { output };
  }
  if (frame.result === undefined || frame.result === null) {
    return isError ? { output: '', isError: true } : { output: '' };
  }
  const serialized =
    typeof frame.result === 'string' ? frame.result : JSON.stringify(frame.result);
  return isError ? { output: serialized, isError: true } : { output: serialized };
}
