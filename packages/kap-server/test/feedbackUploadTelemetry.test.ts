import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Error2, ErrorCodes } from '@moonshot-ai/agent-core-v2';
import { UploadPartHttpError, UploadPartMissingEtagError, UploadPartTimeoutError } from '@moonshot-ai/agent-core-v2/app/auth/feedback/upload';
import { describe, expect, it, vi } from 'vitest';

import { ErrorCode } from '../src/protocol/error-codes';
import { classifyFeedbackUploadError, FeedbackError, FeedbackGateway, feedbackSizeBucket, readFeedbackFile } from '../src/services/feedback/feedbackService';

vi.mock('node:timers/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:timers/promises')>()),
  setTimeout: (ms: number, value?: unknown, options?: { signal?: AbortSignal }) =>
    new Promise((resolve, reject) => {
      const signal = options?.signal;
      if (signal?.aborted) {
        reject(signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError'));
        return;
      }
      const abort = () => {
        clearTimeout(timer);
        reject(signal?.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted.', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve(value);
      }, ms);
      signal?.addEventListener('abort', abort, { once: true });
    }),
}));

describe('feedback upload telemetry classification', () => {
  it('maps feedback errors to bounded categories while keeping upstream HTTP status', () => {
    expect(classifyFeedbackUploadError(new FeedbackError(ErrorCode.AUTH_TOKEN_MISSING, 'Sign in with secret token'))).toEqual({
      error_class: 'auth_required', error_code: '40111',
    });
    expect(classifyFeedbackUploadError(new FeedbackError(ErrorCode.AUTH_TOKEN_UNAUTHORIZED, 'Denied', 403))).toEqual({
      error_class: 'access_denied', error_code: '40112', http_status: 403,
    });
    expect(classifyFeedbackUploadError(new FeedbackError(ErrorCode.FILE_TOO_LARGE, 'Too large', 413))).toEqual({
      error_class: 'file_too_large', error_code: '41301', http_status: 413,
    });
    expect(classifyFeedbackUploadError(new FeedbackError(ErrorCode.SESSION_NOT_FOUND, 'Missing /Users/alice/private'))).toEqual({
      error_class: 'session_not_found', error_code: '40401',
    });
    expect(classifyFeedbackUploadError(new FeedbackError(ErrorCode.FEEDBACK_REJECTED, 'Expired', 409))).toEqual({
      error_class: 'feedback_rejected', error_code: '40936', http_status: 409,
    });
    expect(classifyFeedbackUploadError(new FeedbackError(ErrorCode.INTERNAL_ERROR, 'Upstream body leaked', 502))).toEqual({
      error_class: 'internal', error_code: '50001', http_status: 502,
    });
  });

  it('classifies presign and complete timeouts, network resets, and aborts wrapped by the gateway', () => {
    expect(classifyFeedbackUploadError(
      new FeedbackError(ErrorCode.INTERNAL_ERROR, 'The feedback service could not complete the request.', undefined, {
        cause: new DOMException('timed out', 'TimeoutError'),
      }),
    )).toEqual({ error_class: 'timeout', error_code: '50001' });
    expect(classifyFeedbackUploadError(
      new FeedbackError(ErrorCode.INTERNAL_ERROR, 'The feedback service could not complete the request.', undefined, {
        cause: new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }),
      }),
    )).toEqual({ error_class: 'network', error_code: 'ECONNRESET' });
    expect(classifyFeedbackUploadError(
      new FeedbackError(ErrorCode.INTERNAL_ERROR, 'The feedback service could not complete the request.', undefined, {
        cause: new TypeError('fetch failed', { cause: { code: 'SELF_SIGNED_CERT_IN_CHAIN' } }),
      }),
    )).toEqual({ error_class: 'network', error_code: 'SELF_SIGNED_CERT_IN_CHAIN' });
    expect(classifyFeedbackUploadError(
      new FeedbackError(ErrorCode.INTERNAL_ERROR, 'The feedback service could not complete the request.', undefined, {
        cause: new DOMException('aborted', 'AbortError'),
      }),
    )).toEqual({ error_class: 'aborted', error_code: '50001' });
    expect(classifyFeedbackUploadError(
      new FeedbackError(ErrorCode.INTERNAL_ERROR, 'Rejected', undefined, { cause: new Error('bad json') }),
    )).toEqual({ error_class: 'internal', error_code: '50001' });
  });

  it('classifies storage part HTTP errors, timeouts, aborts, and filesystem or TLS codes', () => {
    expect(classifyFeedbackUploadError(new UploadPartHttpError(2, 403, 'Private XML body with signed url'))).toEqual({
      error_class: 'http', http_status: 403,
    });
    expect(classifyFeedbackUploadError(new UploadPartMissingEtagError(2, 200))).toEqual({
      error_class: 'http', error_code: 'FEEDBACK_MISSING_ETAG', http_status: 200,
    });
    expect(classifyFeedbackUploadError(new UploadPartTimeoutError(1))).toEqual({ error_class: 'timeout' });
    expect(classifyFeedbackUploadError(new DOMException('aborted', 'AbortError'))).toEqual({ error_class: 'aborted' });
    expect(classifyFeedbackUploadError(new Error2(ErrorCodes.SESSION_EXPORT_TOO_LARGE, 'file too large: /tmp/private'))).toEqual({
      error_class: 'file_too_large', error_code: ErrorCodes.SESSION_EXPORT_TOO_LARGE,
    });
    for (const code of [ErrorCodes.SESSION_NOT_FOUND, ErrorCodes.SESSION_EXPORT_NOT_FOUND, ErrorCodes.AGENT_NOT_FOUND]) {
      expect(classifyFeedbackUploadError(new Error2(code, 'missing session: /tmp/private'))).toEqual({
        error_class: 'session_not_found', error_code: code,
      });
    }
    expect(classifyFeedbackUploadError(new Error2(ErrorCodes.FS_IS_DIRECTORY, 'not a file: /tmp/private'))).toEqual({
      error_class: 'fs', error_code: ErrorCodes.FS_IS_DIRECTORY,
    });
    expect(classifyFeedbackUploadError(new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }))).toEqual({
      error_class: 'network', error_code: 'ECONNRESET',
    });
    expect(classifyFeedbackUploadError(new Error('unable to verify', { cause: { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' } }))).toEqual({
      error_class: 'network', error_code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    });
    expect(classifyFeedbackUploadError(
      Object.assign(new Error('PAC resolution failed for https://signed.example.test/session.zip'), {
        code: 'ERR_FEEDBACK_PROXY_RESOLUTION',
      }),
    )).toEqual({ error_class: 'network', error_code: 'ERR_FEEDBACK_PROXY_RESOLUTION' });
    expect(classifyFeedbackUploadError(Object.assign(new Error('disk full /Users/alice'), { code: 'ENOSPC' }))).toEqual({
      error_class: 'fs', error_code: 'ENOSPC',
    });
    expect(classifyFeedbackUploadError(new Error('unexpected'))).toEqual({ error_class: 'unknown' });
  });

  it('classifies TLS handshake, certificate, and protocol codes from direct and nested causes as network', () => {
    const tlsCodes = [
      'EPROTO',
      'ERR_SSL_WRONG_VERSION_NUMBER',
      'ERR_SSL_PACKET_LENGTH_TOO_LONG',
      'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
      'ERR_SSL_TLSV1_ALERT_UNKNOWN_CA',
      'ERR_TLS_HANDSHAKE_TIMEOUT',
      'ERR_TLS_INVALID_PROTOCOL_VERSION',
      'ERR_TLS_CERT_ALTNAME_INVALID',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'CERT_HAS_EXPIRED',
      'CERT_NOT_YET_VALID',
      'DEPTH_ZERO_SELF_SIGNED_CERT',
      'SELF_SIGNED_CERT_IN_CHAIN',
      'UNABLE_TO_GET_CRL',
      'INVALID_CA',
      'HOSTNAME_MISMATCH',
    ];
    for (const code of tlsCodes) {
      expect(classifyFeedbackUploadError(Object.assign(new Error('tls failed'), { code }))).toEqual({
        error_class: 'network', error_code: code,
      });
      expect(classifyFeedbackUploadError(new TypeError('fetch failed', { cause: { code } }))).toEqual({
        error_class: 'network', error_code: code,
      });
      expect(classifyFeedbackUploadError(new Error('upload', { cause: new Error('tls', { cause: { code } }) }))).toEqual({
        error_class: 'network', error_code: code,
      });
    }
  });

  it('classifies real fetch TLS handshake failures as network without leaking TLS details', async () => {
    const server = createServer((_req, res) => { res.end('ok'); });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    try {
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('missing port');
      const failure = await fetch(`https://127.0.0.1:${String(address.port)}`).then(
        () => { throw new Error('expected TLS failure'); },
        (error: unknown) => classifyFeedbackUploadError(error),
      );
      expect(failure.error_class).toBe('network');
      expect(failure.error_code).toMatch(/^ERR_SSL_/);
      expect(JSON.stringify(failure)).not.toContain('SSL routines');
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    }
  });

  it('classifies a 2xx storage part response without ETag from the gateway as http without leaking signed URLs', async ({ onTestFinished }) => {
    const dir = await mkdtemp(join(tmpdir(), 'kimi-feedback-etag-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const archivePath = join(dir, 'session.zip');
    await writeFile(archivePath, 'session');
    const file = await readFeedbackFile('session.zip', archivePath);
    const feedbackUrl = 'https://feedback.example.test/feedback';
    const complete = vi.fn();
    vi.stubGlobal('fetch', (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith(`${feedbackUrl}/`) && init?.method === 'POST' && typeof init.body === 'string') {
        const body = JSON.parse(init.body) as Record<string, unknown>;
        if ('file_hash' in body) {
          return Promise.resolve(Response.json({
            upload: {
              id: 7,
              parts: [{ part_number: 1, method: 'PUT', url: 'https://signed.example.test/part-1?token=sk-example-token', size: file.size }],
            },
          }));
        }
        complete();
        return Promise.resolve(Response.json({}));
      }
      return Promise.resolve(new Response('', { status: 200 }));
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });

    const gateway = new FeedbackGateway(new URL(feedbackUrl), 'sk-example-token');
    const settled = gateway.upload(3, file).then(
      () => { throw new Error('expected missing ETag failure'); },
      (error: unknown) => classifyFeedbackUploadError(error),
    );
    await vi.advanceTimersByTimeAsync(7_000);
    const failure = await settled;
    expect(failure).toEqual({ error_class: 'http', error_code: 'FEEDBACK_MISSING_ETAG', http_status: 200 });
    expect(complete).not.toHaveBeenCalled();
    expect(JSON.stringify(failure)).not.toContain('sk-example-token');
    expect(JSON.stringify(failure)).not.toContain('signed.example.test');
  });

  it('never carries raw messages, paths, URLs, or tokens into telemetry fields', () => {
    const sensitive = 'Bearer sk-example-token https://signed.example.test/session.zip /Users/alice/secret';
    const errors = [
      new FeedbackError(ErrorCode.INTERNAL_ERROR, sensitive, 500),
      new UploadPartHttpError(1, 403, sensitive),
      new UploadPartMissingEtagError(1, 200),
      new Error(sensitive, { cause: { code: 'ECONNREFUSED' } }),
      new Error(sensitive, { cause: Object.assign(new Error(sensitive), { code: 'ERR_SSL_WRONG_VERSION_NUMBER' }) }),
      new TypeError(sensitive, { cause: { code: 'EPROTO', message: sensitive } }),
      new Error2(ErrorCodes.SESSION_NOT_FOUND, sensitive),
      new FeedbackError(ErrorCode.INTERNAL_ERROR, 'gateway failed', undefined, {
        cause: new TypeError(sensitive, { cause: { code: 'ECONNRESET', message: sensitive } }),
      }),
    ];
    for (const error of errors) {
      const serialized = JSON.stringify(classifyFeedbackUploadError(error));
      expect(serialized).not.toContain('sk-example-token');
      expect(serialized).not.toContain('signed.example.test');
      expect(serialized).not.toContain('/Users/alice');
    }
  });

  it('buckets archive sizes at the same boundaries used by client attachment metrics', () => {
    const mib = 1024 * 1024;
    expect(feedbackSizeBucket(0)).toBe('<1mb');
    expect(feedbackSizeBucket(mib - 1)).toBe('<1mb');
    expect(feedbackSizeBucket(mib)).toBe('1-10mb');
    expect(feedbackSizeBucket(10 * mib)).toBe('10-50mb');
    expect(feedbackSizeBucket(50 * mib)).toBe('50-100mb');
    expect(feedbackSizeBucket(100 * mib)).toBe('100-500mb');
    expect(feedbackSizeBucket(500 * mib)).toBe('100-500mb');
    expect(feedbackSizeBucket(500 * mib + 1)).toBe('500mb+');
  });
});
