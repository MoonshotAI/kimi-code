import { ApiError } from '@google/genai';

const EVENT_END = /\r\n\r\n|\n\n|\r\r/;

export function watchStreamErrors(
  response: Response,
  onError: (error: ApiError) => void,
): Response {
  if (!response.ok || response.body === null) return response;
  const decoder = new TextDecoder();
  let pending = '';
  const read = (text: string): void => {
    const events = (pending + text).split(EVENT_END);
    pending = events.pop() ?? '';
    for (const event of events) {
      const error = eventError(event);
      if (error !== undefined) onError(error);
    }
  };
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform: (chunk, controller) => {
        read(decoder.decode(chunk, { stream: true }));
        controller.enqueue(chunk);
      },
      flush: () => {
        const error = eventError(pending);
        if (error !== undefined) onError(error);
      },
    }),
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function eventError(event: string): ApiError | undefined {
  const data = event.trim();
  if (!data.startsWith('data:') || !data.includes('"error"')) return undefined;
  let body: { error?: { code?: unknown } | null } | null;
  try {
    body = JSON.parse(data.slice('data:'.length)) as typeof body;
  } catch {
    return undefined;
  }
  const error = body?.error;
  if (typeof error !== 'object' || error === null) return undefined;
  const { code } = error;
  return new ApiError({
    message: JSON.stringify(body),
    status: typeof code === 'number' && code >= 400 && code < 600 ? code : 500,
  });
}
