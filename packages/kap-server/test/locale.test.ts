import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { sandboxWriteGuard } from '@moonshot-ai/agent-core-v2';
import { getLocale as getEngineLocale } from '@moonshot-ai/kimi-i18n';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

import { ErrorCode } from '../src/protocol/error-codes';
import { type RunningServer, startServer } from '../src/start';
import { authHeaders } from './helpers/auth';
import { TEST_HOST_IDENTITY } from './helpers/hostIdentity';

function localeOf(body: Envelope<unknown>): string {
  const data = body.data as LocaleData | null;
  if (data === null) throw new Error('the locale route returned no data');
  return data.locale;
}

interface LocaleData {
  locale: string;
}

interface Envelope<T> {
  code: number;
  msg: string;
  data: T;
}

const READ_ONLY_POLICY = { mode: 'read-only', workspaceRoot: '/workspace' } as const;

function engineWriteGuardMessage(): string {
  const message = sandboxWriteGuard(READ_ONLY_POLICY, '/workspace/file.txt');
  if (message === undefined) throw new Error('the read-only sandbox policy must veto a write');
  return message;
}

describe('server-v2 /api/v1/locale', () => {
  let server: RunningServer | undefined;
  let home: string | undefined;
  let base: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'kimi-server-locale-'));
    server = await startServer({
      hostIdentity: TEST_HOST_IDENTITY,
      host: '127.0.0.1',
      port: 0,
      homeDir: home,
      logLevel: 'silent',
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    if (server !== undefined) {
      await server.close();
      server = undefined;
    }
    if (home !== undefined) {
      await rm(home, { recursive: true, force: true });
      home = undefined;
    }
  });

  async function call(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: Envelope<unknown> }> {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: authHeaders(server as RunningServer, { 'content-type': 'application/json' }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    } as never);
    return { status: res.status, body: (await res.json()) as Envelope<unknown> };
  }

  it('pushes the locale into the engine, so engine-side strings follow it', async () => {
    const english = await call('POST', '/api/v1/locale', { locale: 'en' });
    expect(english.body.code).toBe(0);
    expect(localeOf(english.body)).toBe('en');
    expect(getEngineLocale()).toBe('en');
    const englishGuard = engineWriteGuardMessage();

    const chinese = await call('POST', '/api/v1/locale', { locale: 'zh' });
    expect(chinese.body.code).toBe(0);
    expect(localeOf(chinese.body)).toBe('zh');
    expect(getEngineLocale()).toBe('zh');
    const chineseGuard = engineWriteGuardMessage();

    expect(chineseGuard).not.toBe(englishGuard);
    expect(chineseGuard).toMatch(/\p{Script=Han}/u);
    expect(englishGuard).not.toMatch(/\p{Script=Han}/u);

    const current = await call('GET', '/api/v1/locale');
    expect(localeOf(current.body)).toBe('zh');

    await call('POST', '/api/v1/locale', { locale: 'en' });
    expect(engineWriteGuardMessage()).toBe(englishGuard);
  });

  it('refuses an unsupported locale and leaves the engine locale untouched', async () => {
    await call('POST', '/api/v1/locale', { locale: 'zh' });
    const before = engineWriteGuardMessage();

    const unsupported = await call('POST', '/api/v1/locale', { locale: 'fr' });
    expect(unsupported.body.code).toBe(ErrorCode.VALIDATION_FAILED);

    const unknownKey = await call('POST', '/api/v1/locale', {
      locale: 'en',
      extra: true,
    });
    expect(unknownKey.body.code).toBe(ErrorCode.VALIDATION_FAILED);

    expect(getEngineLocale()).toBe('zh');
    expect(engineWriteGuardMessage()).toBe(before);

    await call('POST', '/api/v1/locale', { locale: 'en' });
  });
});
