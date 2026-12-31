import { resolveEndpoint } from '#/llm/endpoint';
import {
  errorCode,
  errorStatusCode,
  errorText,
  isAbortError,
  SyntaxRequestFormatError,
  toLlmErrorMessage,
  toLlmSyntaxErrorMessage,
} from '#/llm/protocol/errors';
import type { DecodeSink, LlmModule, ProtocolReply } from '#/llm/protocol/protocol';
import { toLlmUnreachableErrorMessage } from '#/llm/protocol/rules/reachability';
import { toLlmStatusErrorMessage } from '#/llm/protocol/rules/status';
import { passthroughKey, type LlmRequest } from '#/llm/request';
import type {
  LlmDeltaEvent,
  LlmErrorMessage,
  LlmNoticeEvent,
  LlmTiming,
} from '#/llm/response';
import { onAbort } from '#/utils/abort';
import { clock } from '#/utils/clock';
import { log } from '#/utils/log';

export type LlmGenerateEvent = Exclude<LlmDeltaEvent, { readonly type: 'llm.delta.tool_call_end' }> | LlmNoticeEvent;

export interface LlmGenerateFailure {
  readonly error: LlmErrorMessage;
  readonly rawError?: unknown;
}

export interface LlmGenerateControl {
  readonly signal: AbortSignal;
  readonly onEvent?: (event: LlmGenerateEvent) => void;
  readonly onToolCallEnd?: (index?: number | string) => void;
}

function moduleOf(request: LlmRequest): LlmModule {
  return {
    model: {
      ...request.model,
      spec: request.model.spec,
    },
    profile: request.profile ?? {},
    content: request.content,
    options: request.protocol.options,
    passthroughKey: passthroughKey(request.model.spec, request.endpoint),
  };
}

function transportErrorOf(
  request: LlmRequest,
  error: unknown,
  source?: 'stream',
): LlmErrorMessage {
  if (isAbortError(error)) return toLlmErrorMessage(error);
  if (error instanceof SyntaxRequestFormatError) return error.toLlmErrorMessage();
  if (error instanceof Error && error.cause instanceof SyntaxRequestFormatError) return error.cause.toLlmErrorMessage();
  if (source !== 'stream') {
    const unreachable = toLlmUnreachableErrorMessage(error, request.endpoint, 'request');
    if (unreachable !== undefined) return unreachable;
  }
  return request.protocol.base.decodeError(error, source);
}

function credentialErrorOf(request: LlmRequest, error: unknown): LlmErrorMessage {
  const statusCode = errorStatusCode(error);
  if (isAbortError(error)) return transportErrorOf(request, error);
  const carried = readCarriedLlmErrorMessage(error);
  if (carried !== undefined) return carried;
  const unreachable = toLlmUnreachableErrorMessage(error, request.endpoint, 'credentials');
  if (unreachable !== undefined) return unreachable;
  if (statusCode !== 401 && statusCode !== 403) return transportErrorOf(request, error);
  return toLlmStatusErrorMessage({
    statusCode,
    message: errorText(error),
    retryable: false,
    code: errorCode(error),
  });
}

function readCarriedLlmErrorMessage(error: unknown): LlmErrorMessage | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const carry = (error as { readonly toLlmErrorMessage?: unknown }).toLlmErrorMessage;
  if (typeof carry !== 'function') return undefined;
  return (carry as () => LlmErrorMessage).call(error);
}

interface EventSink extends DecodeSink {
  readonly failure: () => LlmGenerateFailure | undefined;
}

interface AttemptClock {
  sent(): void;
  partArrived(): number;
  partConsumed(arrivedAt: number): void;
  timing(): LlmTiming | undefined;
}

interface EluSnapshot {
  readonly active: number;
}

function eventLoopUtilization(previous?: EluSnapshot): EluSnapshot | undefined {
  return (
    performance as {
      eventLoopUtilization?: (previous?: EluSnapshot) => EluSnapshot,
    }
  ).eventLoopUtilization?.(previous);
}

function createAttemptClock(): AttemptClock {
  const startedAt = clock();
  let sentAt: number | undefined;
  let firstPartAt: number | undefined;
  let lastResumeAt = 0;
  let serverDecodeMs = 0;
  let clientConsumeMs = 0;
  let eluStart: EluSnapshot | undefined;
  return {
    sent: () => {
      sentAt = clock();
    },
    partArrived: () => {
      const arrivedAt = clock();
      if (firstPartAt === undefined) {
        firstPartAt = arrivedAt;
        eluStart = eventLoopUtilization();
      } else {
        serverDecodeMs += arrivedAt - lastResumeAt;
      }
      return arrivedAt;
    },
    partConsumed: (arrivedAt) => {
      lastResumeAt = clock();
      clientConsumeMs += lastResumeAt - arrivedAt;
    },
    timing: () => {
      if (firstPartAt === undefined) return undefined;
      const endedAt = clock();
      const sent = sentAt === undefined ? undefined : Math.min(Math.max(sentAt, startedAt), firstPartAt);
      const consumed = Math.round(clientConsumeMs);
      const active = eluStart === undefined ? undefined : eventLoopUtilization(eluStart)?.active;
      return {
        firstTokenLatencyMs: Math.round(firstPartAt - startedAt),
        streamDurationMs: Math.round(endedAt - firstPartAt),
        requestBuildMs: sent === undefined ? undefined : Math.round(sent - startedAt),
        serverFirstTokenMs: sent === undefined ? undefined : Math.round(firstPartAt - sent),
        serverDecodeMs: Math.round(serverDecodeMs + (endedAt - lastResumeAt)),
        clientConsumeMs: consumed,
        clientBlockedMs: active === undefined ? undefined : Math.max(0, Math.round(active) - consumed),
      };
    },
  };
}

function createEventSink(
  control: Pick<LlmGenerateControl, 'onEvent' | 'onToolCallEnd'>,
  attemptClock: AttemptClock,
): EventSink {
  const { onEvent, onToolCallEnd } = control;
  let messageId: string | undefined;
  let failure: LlmGenerateFailure | undefined;
  return {
    onDelta: (part) => {
      const arrivedAt = attemptClock.partArrived();
      const event: LlmGenerateEvent = { type: 'llm.delta.part', part };
      log.debug({ ...event }, 'llm event');
      onEvent?.(event);
      attemptClock.partConsumed(arrivedAt);
    },
    onFinish: (finish) => {
      const event: LlmGenerateEvent = { type: 'llm.delta.finish', finish };
      log.debug({ ...event }, 'llm event');
      onEvent?.(event);
    },
    onMessageId: (id) => {
      if (id === messageId) return;
      messageId = id;
      const event: LlmGenerateEvent = { type: 'llm.delta.message_id', messageId: id };
      log.debug({ ...event }, 'llm event');
      onEvent?.(event);
    },
    onUsage: (usage) => {
      const event: LlmGenerateEvent = { type: 'llm.delta.usage', usage };
      log.debug({ ...event }, 'llm event');
      onEvent?.(event);
    },
    onError: (message) => {
      failure = { error: message };
      log.info({ error: message }, 'llm decoder failed');
    },
    onToolCallEnd: (index) => {
      log.info({ index }, 'llm tool call ended');
      onToolCallEnd?.(index);
    },
    failure: () => failure,
  };
}

function receive<TBody>(
  request: LlmRequest,
  reply: ProtocolReply<TBody>,
  onEvent: ((event: LlmGenerateEvent) => void) | undefined,
): TBody {
  if (reply.headers !== undefined) {
    const headersEvent: LlmGenerateEvent = { type: 'llm.delta.response_header', headers: reply.headers };
    log.debug({ ...headersEvent }, 'llm event');
    onEvent?.(headersEvent);
    const requestId = request.protocol.base.requestId?.(reply.headers);
    if (typeof requestId === 'string' && requestId.length > 0) {
      const requestIdEvent: LlmGenerateEvent = { type: 'llm.delta.request_id', requestId };
      log.debug({ ...requestIdEvent }, 'llm event');
      onEvent?.(requestIdEvent);
    }
  }
  return reply.body;
}

export async function generate(
  request: LlmRequest,
  control: LlmGenerateControl,
): Promise<LlmGenerateFailure | undefined> {
  const { base, options, stream = true } = request.protocol;
  const { signal, onEvent, onToolCallEnd } = control;
  const attemptClock = createAttemptClock();
  const emitTiming = (): void => {
    const timing = attemptClock.timing();
    if (timing === undefined) return;
    const event: LlmGenerateEvent = { type: 'llm.delta.timing', ...timing };
    log.info({ ...event }, 'llm event');
    onEvent?.(event);
  };
  const module = moduleOf(request);
  let encodedRequest: unknown;
  try {
    encodedRequest = base.encode(module, {
      report: (notice) => {
        const event: LlmGenerateEvent = { type: 'llm.notice', notice };
        log.info({ ...event }, 'llm event');
        onEvent?.(event);
      },
    });
  } catch (error) {
    const failure: LlmGenerateFailure = { error: toLlmSyntaxErrorMessage(error) };
    log.info({ ...failure }, 'llm encode failed');
    return failure;
  }
  let streamStarted = false;
  let endpointResolved = false;
  const attempt = new AbortController();
  const abortListener = onAbort(signal, () => attempt.abort(signal.reason));
  try {
    const endpoint = await resolveEndpoint(request.endpoint);
    endpointResolved = true;
    const clientFactory = request.endpoint?.clientFactory;
    const client =
      clientFactory === undefined
        ? base.client(endpoint, options)
        : clientFactory(endpoint);
    const sink = createEventSink({ onEvent, onToolCallEnd }, attemptClock);
    attemptClock.sent();
    const chunks = stream
      ? receive(request, await base.sendStream(client, encodedRequest, attempt.signal), onEvent)
      : base.replay(receive(request, await base.send(client, encodedRequest, attempt.signal), onEvent));
    request.endpoint?.reachability?.confirm();
    streamStarted = stream;
    const decoder = base.decoder(module, sink);
    for await (const chunk of chunks) {
      decoder.push(chunk);
      const failure = sink.failure();
      if (failure !== undefined) {
        emitTiming();
        return failure;
      }
    }
    decoder.end();
    emitTiming();
    return sink.failure();
  } catch (error) {
    emitTiming();
    if (endpointResolved && errorStatusCode(error) !== undefined) request.endpoint?.reachability?.confirm();
    const failure: LlmGenerateFailure = {
      error: endpointResolved
        ? transportErrorOf(request, error, streamStarted ? 'stream' : undefined)
        : credentialErrorOf(request, error),
      rawError: error,
    };
    log.info({ ...failure, err: error }, 'llm transport failed');
    return failure;
  } finally {
    abortListener[Symbol.dispose]();
  }
}
