import { defineProtocol } from '#/llm/protocol/protocol';

import { getGoogleGenAIModelCapability } from './capability';
import { createDecoder, decodeError, googleGenAIRequestId, replay } from './decode';
import type { GoogleGenAIExtraParams } from './extra-params';
import { googleGenAIPipeline, type Request } from './lower';
import { createGoogleGenAITransport } from './transport';

export type {
  GoogleGenAIParams,
  Request as GoogleGenAIRequest,
  NativeMessage as GoogleGenAINativeMessage,
  NativePart as GoogleGenAINativePart,
} from './lower';

export interface GoogleGenAIOptions {
  readonly vertexai?: boolean;
  readonly project?: string;
  readonly location?: string;
  readonly extras?: GoogleGenAIExtraParams;
}

function createAbortException(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

async function* abortableStream<T>(
  stream: AsyncIterable<T>,
  signal: AbortSignal,
): AsyncGenerator<T> {
  for await (const chunk of stream) {
    if (signal.aborted) {
      throw createAbortException();
    }
    yield chunk;
  }
}

export const googleGenAIProtocol = defineProtocol({
  ...googleGenAIPipeline,
  capability: getGoogleGenAIModelCapability,
  client: createGoogleGenAITransport,
  send: (client, request: Request, signal) => client.send(request.params, signal),
  sendStream: async (client, request: Request, signal) => {
    const { body, headers } = await client.sendStream(request.params, signal);
    return { body: abortableStream(body, signal), headers };
  },
  decoder: (_module, sink) => createDecoder(sink),
  replay: (response: unknown) => replay(response),
  requestId: googleGenAIRequestId,
  decodeError,
});
