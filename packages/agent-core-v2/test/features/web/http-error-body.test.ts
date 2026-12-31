import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { slashPathOf } from '@moonshot-ai/testkit/fixtures';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IAgentTaskOutputService } from '#/features/task/agent/taskOutput';
import { IWebFetchService } from '#/features/web/app/web';
import { IFetchURLTool } from '#/features/web/tools/fetch-url/fetch-url';
import { ERROR_BODY_MAX_BYTES, readBoundedResponseText, readHttpErrorBody } from '#/features/web/app/http-error-body';
import { LocalFetchURLProvider } from '#/features/web/app/providers/local-fetch-url';
import { MoonshotFetchURLProvider } from '#/features/web/app/providers/moonshot-fetch-url';
import { MoonshotWebSearchProvider } from '#/features/web/app/webSearch/providers/moonshot-web-search';
import { WebSearchTool } from '#/features/web/tools/web-search/webSearchTool';
import { stubLoopWithHooks } from '../../agent/loop/stubs';
import type { UrlFetcher } from '#/features/web/app/tools/fetch-url-types';
import { FetchURLTool } from '#/features/web/tools/fetch-url/fetchUrlTool';

import { executeTool, toolResultText } from '../../tools/fixtures/execute-tool';
import { appService, homeDirServices, openTestAgent, taskServices } from '../../harness';

const temporaryDirectories: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(async (directory) => {
    await rm(directory, { recursive: true, force: true });
  }));
});

async function execute(fetcher: UrlFetcher, taskOutputs?: IAgentTaskOutputService) {
  const tool = new FetchURLTool(
    { _serviceBrand: undefined, getUrlFetcher: () => fetcher },
    taskOutputs ?? { writeTaskOutput: async () => undefined } as unknown as IAgentTaskOutputService,
  );
  const result = await executeTool(tool, {
    turnId: 0,
    toolCallId: 'call_fetch',
    args: { url: 'https://example.com/resource' },
    signal: new AbortController().signal,
  });
  return { result, text: toolResultText(result) };
}

describe('HTTP error bodies', () => {
  it('returns short plain-text and JSON error bodies in full without redundant status', async () => {
    const textProvider = new LocalFetchURLProvider({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        'Please set a user-agent and respect our robot policy.',
        { status: 403, statusText: 'Forbidden', headers: { 'content-type': 'text/plain' } },
      )),
    });
    const text = await execute(textProvider);
    expect(text.result.outcome.type).toBe('failed');
    expect(text.text).toBe('Failed to fetch URL: HTTP 403 Forbidden\n\nPlease set a user-agent and respect our robot policy.');
    expect(text.text).not.toContain('Status: 403');

    const jsonProvider = new LocalFetchURLProvider({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        JSON.stringify({ message: '/public/collection/v1/search was retired; use /public/collection/v1.1/search' }),
        { status: 410, headers: { 'content-type': 'application/json' } },
      )),
    });
    const json = await execute(jsonProvider);
    expect(json.text).toContain('/public/collection/v1.1/search');
    expect(json.text).not.toContain('Status: 410');
  });

  it('cleans a large HTML error page, preserves the original on disk, and links to it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'fetch-error-body-'));
    temporaryDirectories.push(directory);
    const outputPath = join(directory, 'error-output.log');
    const writeTaskOutput = vi.fn(async (_taskId: string, raw: string) => {
      await writeFile(outputPath, raw, 'utf8');
      return outputPath;
    });
    const html = `<html><head><title>Upstream request failed</title><style>${'css-noise '.repeat(500)}</style><script>${'js-noise '.repeat(500)}</script></head><body><h1>Request blocked</h1><p>ROOT_CAUSE_MARKER_NEAR_MIDDLE</p><p>${'detail '.repeat(700)}</p><footer>TAIL_REQUEST_ID_ABC123</footer></body></html>`;
    expect(html.length).toBeGreaterThan(10_000);
    const provider = new LocalFetchURLProvider({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(html, {
        status: 403,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      })),
    });

    const { text } = await execute(provider, { writeTaskOutput } as unknown as IAgentTaskOutputService);

    expect(text).toContain('HTTP 403');
    expect(text).toContain('ROOT_CAUSE_MARKER_NEAR_MIDDLE');
    expect(text).toContain('TAIL_REQUEST_ID_ABC123');
    expect(text).toContain('characters omitted');
    expect(text).not.toContain('<style>');
    expect(text).not.toContain('<script>');
    expect(text).not.toContain('css-noise');
    expect(text).not.toContain('js-noise');
    expect(text).toContain(`output_path: ${outputPath}`);
    expect(text).toContain('next_step: Use Read with output_path');
    expect(text.length).toBeLessThan(4_000);
    expect(writeTaskOutput).toHaveBeenCalledOnce();
    const [, raw] = writeTaskOutput.mock.calls[0]!;
    expect(raw).toBe(html);
    expect(await readFile(outputPath, 'utf8')).toBe(html);
  });

  it('does not persist short errors and still returns previews if persistence fails', async () => {
    const shortWrite = vi.fn();
    const shortProvider = new LocalFetchURLProvider({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('missing', { status: 404 })),
    });
    await execute(shortProvider, { writeTaskOutput: shortWrite } as unknown as IAgentTaskOutputService);
    expect(shortWrite).not.toHaveBeenCalled();

    const longProvider = new LocalFetchURLProvider({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('e'.repeat(4_000), { status: 500 })),
    });
    const { text } = await execute(longProvider, {
      writeTaskOutput: async () => { throw new Error('disk unavailable'); },
    } as unknown as IAgentTaskOutputService);
    expect(text).toContain('characters omitted');
    expect(text).not.toContain('output_path:');
    expect(text).not.toContain('disk unavailable');
  });

  it('uses the real Agent container and task output service to save a readable error body', async () => {
    const home = await mkdtemp(join(tmpdir(), 'fetch-error-agent-home-'));
    temporaryDirectories.push(home);
    const html = `<html><body>REAL_AGENT_ERROR ${'detail '.repeat(500)} REAL_AGENT_TAIL</body></html>`;
    const fetcher: UrlFetcher = {
      fetch: () => new LocalFetchURLProvider({
        fetchImpl: async () => new Response(html, { status: 502, headers: { 'content-type': 'text/html' } }),
      }).fetch('https://example.com/error'),
    };
    const agent = await openTestAgent(
      homeDirServices(home),
      taskServices(),
      appService(IWebFetchService, { _serviceBrand: undefined, getUrlFetcher: () => fetcher }),
    );
    try {
      const result = await executeTool(agent.get(IFetchURLTool), { args: { url: 'https://example.com/error' } });
      const text = toolResultText(result);
      expect(result.outcome.type).toBe('failed');
      const outputPath = /^output_path: (.+)$/m.exec(text)?.[1];
      expect(outputPath).toBeDefined();
      expect(outputPath).toContain(slashPathOf(home));
      const raw = await readFile(outputPath!, 'utf8');
      expect(raw).toBe(html);
      expect(raw).toContain('REAL_AGENT_TAIL');
      expect(text.length).toBeLessThan(4_000);
    } finally {
      await agent.dispose();
    }
  });

  it('stops reading and cancels an oversized response stream at 64 KiB', async () => {
    let reads = 0;
    let cancels = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads += 1;
        controller.enqueue(new Uint8Array(32 * 1024).fill(97));
      },
      cancel() {
        cancels += 1;
      },
    });
    const body = await readBoundedResponseText(new Response(stream, { status: 502 }));
    expect(body.bytesRead).toBe(ERROR_BODY_MAX_BYTES);
    expect(body.truncated).toBe(true);
    expect(body.text).toHaveLength(ERROR_BODY_MAX_BYTES);
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThan(10);
    expect(cancels).toBe(1);
  });

  it('preserves HTTP status and short details when the response stream fails', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new TypeError('terminated'));
      },
    });
    const provider = new LocalFetchURLProvider({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(stream, { status: 401 })),
    });
    const { result, text } = await execute(provider);
    expect(result.outcome.type).toBe('failed');
    expect(text).toContain('HTTP 401');
    expect(text).not.toBe('Failed to fetch URL: terminated');
  });

  it('removes script and style noise from HTML fragments without a body element', async () => {
    const provider = new LocalFetchURLProvider({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        '<h1>Blocked</h1><script>js-noise()</script><style>css-noise</style><p>Reason</p>',
        { status: 403, headers: { 'content-type': 'text/html' } },
      )),
    });
    const { text } = await execute(provider);
    expect(text).toContain('Blocked');
    expect(text).toContain('Reason');
    expect(text).not.toContain('js-noise');
    expect(text).not.toContain('css-noise');
  });

  it('reports a truncated response even when the cleaned preview is short', async () => {
    const html = `<html><body>Denied${'<style>'.concat('x'.repeat(ERROR_BODY_MAX_BYTES), '</style><p>Unread</p>')}</body></html>`;
    const provider = new LocalFetchURLProvider({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(html, {
        status: 403,
        headers: { 'content-type': 'text/html' },
      })),
    });
    const { text } = await execute(provider);
    expect(text).toContain('Denied');
    expect(text).toContain(`response truncated after ${String(ERROR_BODY_MAX_BYTES)} bytes`);
    expect(text).not.toContain('xxxxx');
  });

  it('does not mark an exact 64 KiB response as truncated', async () => {
    const raw = 'x'.repeat(ERROR_BODY_MAX_BYTES);
    const body = await readBoundedResponseText(new Response(raw, {
      headers: { 'content-length': String(ERROR_BODY_MAX_BYTES) },
    }));
    expect(body.bytesRead).toBe(ERROR_BODY_MAX_BYTES);
    expect(body.text).toBe(raw);
    expect(body.truncated).toBe(false);
  });

  it('decodes a declared charset and removes a trailing partial character', async () => {
    const gbk = Uint8Array.from([0xd5, 0xe2, 0xca, 0xc7, 0xb4, 0xed, 0xce, 0xf3]);
    const body = await readBoundedResponseText(new Response(gbk, {
      headers: { 'content-type': 'text/plain; charset="gbk"' },
    }));
    expect(body.text).toBe('这是错误');

    const utf8 = new TextEncoder().encode('错误');
    const partial = await readBoundedResponseText(new Response(utf8, {
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    }), utf8.length - 1);
    expect(partial.truncated).toBe(true);
    expect(partial.text.endsWith('\uFFFD')).toBe(false);

    const empty = await readBoundedResponseText(new Response(null, { status: 404 }));
    expect(empty).toEqual({ text: '', bytesRead: 0, truncated: false });
  });

  it('keeps status text tidy when there is no reason phrase', async () => {
    const empty = await readHttpErrorBody(new Response(null, { status: 404, statusText: '' }));
    expect(empty.message).toBe('HTTP 404');
    const provider = new LocalFetchURLProvider({
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('not found', { status: 404, statusText: '' })),
    });
    const { text } = await execute(provider);
    expect(text).toBe('Failed to fetch URL: HTTP 404\n\nnot found');
  });

  it('preserves network causes and removes the misleading network label from extraction errors', async () => {
    const cause = await execute({
      fetch: async () => {
        throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:1234') });
      },
    });
    expect(cause.text).toContain('fetch failed');
    expect(cause.text).toContain('connect ECONNREFUSED 127.0.0.1:1234');

    const extraction = await execute({
      fetch: async () => { throw new Error('Failed to extract meaningful content from the page.'); },
    });
    expect(extraction.text).not.toContain('network error');
    expect(extraction.text).toContain('Failed to extract meaningful content');
  });

  it('preserves both remote and local failure summaries and the local raw error body', async () => {
    const remote = new MoonshotFetchURLProvider({
      baseUrl: 'https://example.com/fetch',
      apiKey: 'test-key',
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('upstream capacity exhausted', { status: 503 })),
      localFallback: new LocalFetchURLProvider({
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('local target missing', { status: 404 })),
      }),
    });
    const { result, text } = await execute(remote);
    expect(result.outcome.type).toBe('failed');
    expect(text).toContain('HTTP 503');
    expect(text).toContain('upstream capacity exhausted');
    expect(text).toContain('HTTP 404');
    expect(text).toContain('local target missing');
  });

  it('keeps bounded head and tail summaries and the local raw body when both remote and local fail', async () => {
    const remote = new MoonshotFetchURLProvider({
      baseUrl: 'https://example.com/fetch',
      apiKey: 'test-key',
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('upstream capacity exhausted', { status: 503 })),
      localFallback: new LocalFetchURLProvider({
        fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(
          `LOCAL_ERROR_HEAD ${'detail '.repeat(500)} LOCAL_ERROR_TAIL`,
          { status: 404, headers: { 'content-type': 'text/plain' } },
        )),
      }),
    });
    const writeTaskOutput = vi.fn(async (_taskId: string, _raw: string) => '/tmp/fetch-error-local.log');
    const { result, text } = await execute(remote, { writeTaskOutput } as unknown as IAgentTaskOutputService);
    expect(result.outcome.type).toBe('failed');
    expect(text).toContain('HTTP 503');
    expect(text).toContain('upstream capacity exhausted');
    expect(text).toContain('HTTP 404');
    expect(text).toContain('LOCAL_ERROR_HEAD');
    expect(text).toContain('LOCAL_ERROR_TAIL');
    expect(text).toContain('characters omitted');
    expect(text).toContain('output_path: /tmp/fetch-error-local.log');
    expect(text.length).toBeLessThan(4_000);
    expect(writeTaskOutput).toHaveBeenCalledOnce();
    expect(writeTaskOutput.mock.calls[0]![1]).toContain('LOCAL_ERROR_TAIL');
  });

  it('preserves the remote raw body when the local fallback has no body to save', async () => {
    const remote = new MoonshotFetchURLProvider({
      baseUrl: 'https://example.com/fetch',
      apiKey: 'test-key',
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        `REMOTE_ERROR_HEAD ${'detail '.repeat(500)} REMOTE_ERROR_TAIL`,
        { status: 503, headers: { 'content-type': 'text/plain' } },
      )),
      localFallback: { fetch: async () => { throw new Error('local connection refused'); } },
    });
    const writeTaskOutput = vi.fn(async (_taskId: string, _raw: string) => '/tmp/fetch-error-remote.log');
    const { text } = await execute(remote, { writeTaskOutput } as unknown as IAgentTaskOutputService);
    expect(text).toContain('REMOTE_ERROR_HEAD');
    expect(text).toContain('REMOTE_ERROR_TAIL');
    expect(text).toContain('local connection refused');
    expect(text).toContain('output_path: /tmp/fetch-error-remote.log');
    expect(text.length).toBeLessThan(4_000);
    expect(writeTaskOutput).toHaveBeenCalledOnce();
    expect(writeTaskOutput.mock.calls[0]![1]).toContain('REMOTE_ERROR_TAIL');
  });

  it('bounds and cleans WebSearch HTML error responses while retaining HTTP classification', async () => {
    const provider = new MoonshotWebSearchProvider({
      baseUrl: 'https://example.com/search',
      apiKey: 'test-key',
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(
        `<html><head><style>${'css '.repeat(10_000)}</style></head><body>Search temporarily unavailable</body></html>`,
        { status: 502, headers: { 'content-type': 'text/html' } },
      )),
    });
    const error = await provider.search('query').catch((error: unknown) => error);
    expect(error).toBeInstanceOf(Error);
    const message = (error as Error).message;
    expect(message).toContain('HTTP 502');
    expect(message).toContain('Search temporarily unavailable');
    expect(message).not.toContain('css css');
    expect(message.length).toBeLessThan(250);

    const unauthorized = new MoonshotWebSearchProvider({
      baseUrl: 'https://example.com/search',
      apiKey: 'test-key',
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new TypeError('terminated'));
        },
      }), { status: 401 })),
    });
    const tool = new WebSearchTool({
      _serviceBrand: undefined,
      hasWebSearchProvider: () => true,
      getWebSearchProvider: () => unauthorized,
    }, stubLoopWithHooks());
    const result = await executeTool(tool, { args: { query: 'docs' } });
    expect(result.outcome.type).toBe('failed');
    expect(toolResultText(result)).toContain('Search failed (authentication)');
    expect(toolResultText(result)).toContain('HTTP 401');
  });
});
