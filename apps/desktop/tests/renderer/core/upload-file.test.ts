import { afterEach, describe, expect, it, vi } from 'vitest';
import { DaemonKimiWebApi } from '../../../src/renderer/core/api/daemon/client';
import { DaemonApiError, DaemonNetworkError, isDaemonTimeoutError } from '../../../src/renderer/core/api/errors';

const identity = {
  clientId: 'web_t',
  clientName: 't',
  clientVersion: '0',
  clientUiMode: 'web',
};

function makeApi() {
  return new DaemonKimiWebApi({
    origin: 'http://test.local',
    identity,
  });
}

class FakeXhr {
  static instances: FakeXhr[] = [];
  upload = {
    onprogress: null as ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null,
    onload: null as (() => void) | null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  onabort: (() => void) | null = null;
  timeout = 0;
  status = 200;
  statusText = 'OK';
  responseText = '';
  method = '';
  url = '';
  headers: Record<string, string> = {};
  aborted = false;
  sent = false;
  static responseBody = '';
  static progressEvents: Array<{ loaded: number; total: number }> = [];

  constructor() {
    FakeXhr.instances.push(this);
  }
  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  send(): void {
    this.sent = true;
    queueMicrotask(() => {
      if (this.aborted) return;
      for (const event of FakeXhr.progressEvents) {
        this.upload.onprogress?.({ lengthComputable: true, ...event });
      }
      this.responseText = FakeXhr.responseBody;
      this.onload?.();
    });
  }
  abort(): void {
    this.aborted = true;
    if (this.sent) this.onabort?.();
  }
}

function stubXhr(response: unknown, progress: Array<{ loaded: number; total: number }> = []): void {
  FakeXhr.instances = [];
  FakeXhr.progressEvents = progress;
  FakeXhr.responseBody = JSON.stringify(response);
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
}

describe('uploadFile transport', () => {
  it('records why an upload failed for the diagnostics the user can send', async () => {
    const restFailure = vi.fn();
    const api = new DaemonKimiWebApi({ origin: 'http://test.local', identity, tracer: { restFailure } });
    const upload = async (fail: (xhr: FakeXhr) => void) => {
      stubXhr({});
      vi.stubGlobal('XMLHttpRequest', class extends FakeXhr {
        override send(): void {
          this.sent = true;
        }
      });
      const result = api.uploadFile({ file: new Blob(['x']), name: 'a.png', onProgress: () => {} });
      const xhr = await vi.waitFor(() => {
        expect(FakeXhr.instances[0]?.sent).toBe(true);
        return FakeXhr.instances[0]!;
      });
      fail(xhr);
      await expect(result).rejects.toBeInstanceOf(DaemonNetworkError);
    };
    await upload((xhr) => xhr.onerror?.());
    await upload((xhr) => xhr.ontimeout?.());
    await upload((xhr) => {
      xhr.responseText = '<html>';
      xhr.onload?.();
    });
    expect(restFailure.mock.calls.map(([failure]) => failure)).toEqual([
      expect.objectContaining({ method: 'POST', path: '/files', phase: 'fetch', error: 'OK' }),
      expect.objectContaining({ method: 'POST', path: '/files', phase: 'fetch', error: 'timeout' }),
      expect.objectContaining({ method: 'POST', path: '/files', phase: 'parse', status: 200, bodyPreview: '<html>', error: expect.any(SyntaxError) }),
    ]);
  });

  it('with a progress consumer: takes the XHR path and forwards byte progress', async () => {
    stubXhr(
      { code: 0, msg: '', data: { id: 'f_1', name: 'a.png', media_type: 'image/png', size: 100 }, request_id: 'req_t' },
      [
        { loaded: 40, total: 100 },
        { loaded: 100, total: 100 },
      ],
    );
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const seen: Array<[number, number]> = [];

    const result = await makeApi().uploadFile({
      file: new Blob(['x']),
      name: 'a.png',
      onProgress: (loaded, total) => seen.push([loaded, total]),
    });

    expect(FakeXhr.instances).toHaveLength(1);
    expect(FakeXhr.instances[0]!.method).toBe('POST');
    expect(FakeXhr.instances[0]!.url).toBe('http://test.local/api/v1/files');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(seen).toEqual([
      [40, 100],
      [100, 100],
    ]);
    expect(result).toEqual({ id: 'f_1', name: 'a.png', mediaType: 'image/png', size: 100 });
  });

  it('without a progress consumer: keeps the fetch path (no XHR constructed)', async () => {
    stubXhr({ code: 0, msg: '', data: {}, request_id: 'req_t' });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ code: 0, msg: '', data: { id: 'f_2', name: 'b.pdf', media_type: 'application/pdf', size: 7 }, request_id: 'req_t' }), { status: 200 }),
      ),
    );

    const result = await makeApi().uploadFile({ file: new Blob(['x']), name: 'b.pdf' });

    expect(FakeXhr.instances).toHaveLength(0);
    expect(result.id).toBe('f_2');
  });

  it('raises DaemonApiError with the envelope code on the XHR path too', async () => {
    stubXhr({ code: 41301, msg: 'file too large', data: null, request_id: 'req_t' });
    await expect(makeApi().uploadFile({ file: new Blob(['x']), onProgress: () => {} })).rejects.toMatchObject({
      code: 41301,
      message: 'file too large',
    });
    await expect(makeApi().uploadFile({ file: new Blob(['x']), onProgress: () => {} })).rejects.toBeInstanceOf(DaemonApiError);
  });

  it.each([
    { name: 'the connection drops', settle: (xhr: FakeXhr) => xhr.onerror?.(), message: 'Network error calling POST /files', phase: 'fetch' },
    { name: 'the server takes too long', settle: (xhr: FakeXhr) => xhr.ontimeout?.(), message: 'Timeout calling POST /files', phase: 'fetch' },
    {
      name: 'a proxy answers with a page of its own',
      settle: (xhr: FakeXhr) => {
        xhr.status = 502;
        xhr.statusText = 'Bad Gateway';
        xhr.responseText = '<html>Bad Gateway</html>';
        xhr.onload?.();
      },
      message: 'Failed to parse JSON response from POST /files',
      phase: 'parse',
      details: { status: 502, statusText: 'Bad Gateway', bodyPreview: '<html>Bad Gateway</html>' },
    },
  ])('fails the upload with the reason when $name', async ({ settle, message, phase, details = {} }) => {
    stubXhr({});
    vi.spyOn(FakeXhr.prototype, 'send').mockImplementation(function send(this: FakeXhr) {
      this.sent = true;
      queueMicrotask(() => settle(this));
    });
    const removeListener = vi.fn();
    const signal = Object.assign(new AbortController().signal, { removeEventListener: removeListener });
    const upload = makeApi().uploadFile({ file: new Blob(['x']), name: 'a.png', onProgress: () => {}, signal });
    const error = await upload.catch((reason: unknown) => reason);
    vi.restoreAllMocks();
    expect(error).toBeInstanceOf(DaemonNetworkError);
    expect(error).toMatchObject({ message, phase, method: 'POST', path: '/files', ...details });
    expect(removeListener).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('aborts an in-flight XHR upload through AbortSignal', async () => {
    stubXhr({ code: 0, msg: '', data: {}, request_id: 'req_t' });
    const controller = new AbortController();
    const upload = makeApi().uploadFile({
      file: new Blob(['x']),
      onProgress: () => {},
      signal: controller.signal,
    });

    controller.abort();

    await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    expect(FakeXhr.instances[0]!.aborted).toBe(true);
  });
});

describe('bounded media previews', () => {
  it.each(['file', 'session'] as const)('requests only a prefix through the %s media endpoint', async (kind) => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), {
      status: 206,
      headers: { 'content-type': 'video/mp4', 'content-length': '3', 'content-range': 'bytes 0-2/10000000' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const controller = new AbortController();
    const options = { prefixBytes: 3, signal: controller.signal };
    const api = makeApi();
    const blob = kind === 'file'
      ? await api.getFileBlob('f_1', options)
      : await api.getSessionMediaBlob('s_1', 'f_1', options);

    expect(blob.size).toBe(3);
    expect(blob.type).toBe('video/mp4');
    const [url, request] = fetchMock.mock.calls[0]!;
    expect(url).toContain(kind === 'file' ? '/files/f_1' : '/sessions/s_1/media/f_1');
    expect(request.headers.Range).toBe('bytes=0-2');
    controller.abort();
    expect(request.signal.aborted).toBe(true);
  });

  it('cancels a response that ignores Range and advertises the full file', async () => {
    const cancel = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new ReadableStream({ cancel }), {
      status: 200, headers: { 'content-length': '10000000' },
    })));
    await expect(makeApi().getFileBlob('video', { prefixBytes: 3 }))
      .rejects.toMatchObject({ name: 'FileTooLargeError', limit: 3 });
    expect(cancel).toHaveBeenCalled();
  });

  it('enforces the cap on a chunked response without Content-Length', async () => {
    const cancel = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3, 4]));
      },
      cancel,
    }), { status: 206 })));
    await expect(makeApi().getFileBlob('video', { prefixBytes: 3 }))
      .rejects.toMatchObject({ name: 'FileTooLargeError', limit: 3 });
    expect(cancel).toHaveBeenCalled();
  });
});

 it('rejects an already-aborted upload without sending the XHR', async () => {
  stubXhr({ code: 0, data: {} });
  const controller = new AbortController();
  controller.abort();
  await expect(makeApi().uploadFile({ file: new Blob(['video']), onProgress: () => {}, signal: controller.signal }))
    .rejects.toMatchObject({ name: 'AbortError' });
  expect(FakeXhr.instances[0]?.sent).toBe(false);
});

describe('transfers over a slow connection', () => {
  const MB = 1_000_000;
  const META = { code: 0, msg: '', data: { id: 'f_1', name: 'a.mov', media_type: 'video/quicktime', size: 100 }, request_id: 'req_t' };

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  class ManualXhr extends FakeXhr {
    override send(): void {
      this.sent = true;
    }
    advance(loaded: number, total = 100): void {
      this.upload.onprogress?.({ lengthComputable: true, loaded, total });
    }
    respond(): void {
      this.responseText = JSON.stringify(META);
      this.onload?.();
    }
  }

  async function pass(ms: number, xhr?: ManualXhr): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    if (xhr !== undefined && xhr.timeout > 0 && xhr.timeout <= Date.now()) xhr.ontimeout?.();
  }

  function startUpload(signal?: AbortSignal) {
    vi.useFakeTimers({ now: 0 });
    FakeXhr.instances = [];
    vi.stubGlobal('XMLHttpRequest', ManualXhr);
    const upload = makeApi().uploadFile({ file: new Blob(['x']), name: 'a.mov', onProgress: () => {}, signal });
    void upload.catch(() => undefined);
    return { upload, xhr: FakeXhr.instances[0] as ManualXhr };
  }

  it('attaches a file whose upload takes minutes', async () => {
    const { upload, xhr } = startUpload();
    for (let loaded = 10; loaded <= 100; loaded += 10) {
      await pass(20_000, xhr);
      xhr.advance(loaded * MB, 100 * MB);
    }
    xhr.upload.onload?.();
    await pass(60_000, xhr);
    xhr.respond();

    await expect(upload).resolves.toMatchObject({ id: 'f_1' });
  });

  it.each([
    { stall: 'before any byte is sent', size: 50 * MB, loaded: 0, limit: 30_000 },
    { stall: 'partway through', size: 50 * MB, loaded: 20 * MB, limit: 30_000 },
    { stall: 'after the last byte of a screenshot', size: 0.2 * MB, loaded: 0.2 * MB, limit: 40_000 },
    { stall: 'after the last byte of a video', size: 50 * MB, loaded: 50 * MB, limit: 300_000 },
  ])('gives up on an upload that stops $stall', async ({ size, loaded, limit }) => {
    const { upload, xhr } = startUpload();
    if (loaded > 0) xhr.advance(loaded, size);
    if (loaded === size) xhr.upload.onload?.();
    await pass(limit - 1, xhr);
    expect(xhr.aborted).toBe(false);
    await pass(1, xhr);

    const error: unknown = await upload.catch((reason: unknown) => reason);
    expect(error).toMatchObject({ message: 'Timeout calling POST /files', timeoutMs: limit });
    expect(isDaemonTimeoutError(error)).toBe(true);
    expect(xhr.aborted).toBe(true);
  });

  function startDownload(signal?: AbortSignal) {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => { controller.abort(new DOMException('timed out', 'TimeoutError')); }, ms);
      return controller.signal;
    });
    let body!: ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          body = controller;
        },
      });
      init.signal!.addEventListener('abort', () => body.error(init.signal!.reason));
      return new Response(stream, { headers: { 'content-type': 'video/quicktime' } });
    }));
    const download = makeApi().getFileBlob('f_1', { signal });
    void download.catch(() => undefined);
    return { download, send: () => body.enqueue(new Uint8Array(10)), finish: () => body.close() };
  }

  it('downloads a file that takes minutes to arrive', async () => {
    const { download, send, finish } = startDownload();
    for (let chunk = 0; chunk < 10; chunk += 1) {
      await pass(20_000);
      send();
    }
    await pass(20_000);
    finish();

    const blob = await download;
    expect(blob.size).toBe(100);
    expect(blob.type).toBe('video/quicktime');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives up on a download that stops partway', async () => {
    const { download, send } = startDownload();
    await pass(20_000);
    send();
    await pass(30_000);

    const error: unknown = await download.catch((reason: unknown) => reason);
    expect(isDaemonTimeoutError(error)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('reports a download the user stopped partway as stopped', async () => {
    const controller = new AbortController();
    const { download, send } = startDownload(controller.signal);
    send();
    await pass(0);
    controller.abort();

    await expect(download).rejects.toMatchObject({ name: 'AbortError' });
  });
});
