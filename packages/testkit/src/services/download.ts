import { TestkitError } from '#/errors';

export function createAssetDownload(content: string | Uint8Array, advertisedBytes = Buffer.byteLength(content)) {
  const downloads: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    if (method !== 'GET') throw new TestkitError(`Unexpected download method ${method} for ${url}`);
    downloads.push(url);
    const body = typeof content === 'string' ? content : new Uint8Array(content);
    return new Response(body, { headers: { 'content-length': String(advertisedBytes) } });
  };
  return { fetch, downloads };
}

export interface WebbridgeOptions {
  readonly statusSequence?: readonly (object | 'error')[];
  readonly binary?: Uint8Array;
  readonly binaryError?: string;
}

export function createWebbridge(options: WebbridgeOptions) {
  const binary = createAssetDownload(options.binary ?? new Uint8Array([1, 2, 3, 4]));
  const steps = options.statusSequence ?? [];
  let calls = 0;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === 'http://127.0.0.1:10086/status') {
      const step = steps[Math.min(calls++, steps.length - 1)];
      if (step === 'error' || step === undefined) throw new Error('connection refused');
      return Response.json(step);
    }
    if (!url.startsWith('https://cdn.kimi.com/webbridge/')) throw new TestkitError(`Unexpected webbridge URL ${url}`);
    if (options.binaryError !== undefined) throw new Error(options.binaryError);
    return binary.fetch(input, init);
  };
  return { fetch, downloads: binary.downloads, get statusCalls() { return calls; } };
}
