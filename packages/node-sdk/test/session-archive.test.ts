import { describe, expect, it, mock } from 'bun:test';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import type * as KosongModule from '@moonshot-ai/core';

import { createKimiHarness, type KimiError } from '#/index';

import { makeTempDir, waitForSDKEvent } from './session-runtime-helpers';
import { TEST_IDENTITY } from './test-identity';

void mock.module('@moonshot-ai/core', () => {
  const actual = createRequire(import.meta.url)('@moonshot-ai/core') as typeof KosongModule;
  return {
    ...actual,
    createProvider: () => ({
      name: 'fake',
      modelName: 'fake-model',
      thinkingEffort: null,
      async generate(
        _systemPrompt: string,
        _tools: unknown,
        _history: unknown,
        options?: { readonly signal?: AbortSignal },
      ) {
        await waitForAbort(options?.signal);
        throwAbortError();
      },
      withThinking() {
        return this;
      },
    }),
  };
});

const tempDirs: string[] = [];

async function newHarness(prefix: string) {
  const homeDir = await makeTempDir(tempDirs, `${prefix}-home-`);
  const workDir = await makeTempDir(tempDirs, `${prefix}-work-`);
  const harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
  return { harness, homeDir, workDir };
}

async function idsOf(
  harness: ReturnType<typeof createKimiHarness>,
  workDir: string,
  archivedOnly?: boolean,
): Promise<string[]> {
  const sessions = await harness.listSessions({ workDir, archivedOnly });
  return sessions.map((session) => session.id).toSorted();
}

describe('node-sdk session archive', () => {
  it('archives, lists archived-only, and restores without deleting files', async () => {
    const { harness, workDir } = await newHarness('kimi-sdk-archive');
    try {
      const archived = await harness.createSession({ id: 'ses_archive_a', workDir });
      await delay(5);
      await harness.createSession({ id: 'ses_archive_b', workDir });
      const sessionDir = archived.summary?.sessionDir;
      expect(sessionDir).toBeDefined();

      await harness.setSessionArchived('ses_archive_a', true);

      expect(existsSync(sessionDir!)).toBe(true);
      expect(await idsOf(harness, workDir)).toEqual(['ses_archive_b']);
      expect(await idsOf(harness, workDir, true)).toEqual(['ses_archive_a']);

      await harness.setSessionArchived('ses_archive_a', false);

      expect(existsSync(sessionDir!)).toBe(true);
      expect(await idsOf(harness, workDir)).toEqual(['ses_archive_a', 'ses_archive_b']);
      expect(await idsOf(harness, workDir, true)).toEqual([]);
    } finally {
      await harness.close();
    }
  });

  it('fills an archived-only page without leaving a stale cursor', async () => {
    const { harness, workDir } = await newHarness('kimi-sdk-archive-page');
    try {
      await harness.createSession({ id: 'ses_page_archived', workDir });
      await delay(5);
      await harness.createSession({ id: 'ses_page_active_1', workDir });
      await delay(5);
      await harness.createSession({ id: 'ses_page_active_2', workDir });
      await harness.setSessionArchived('ses_page_archived', true);

      const page = await harness.listSessionsPage({ workDir, archivedOnly: true, limit: 1 });

      expect(page.items.map((session) => session.id)).toEqual(['ses_page_archived']);
      expect(page.nextCursor).toBeUndefined();
    } finally {
      await harness.close();
    }
  });

  it('rejects archiving an unknown session with session.not_found', async () => {
    const { harness, workDir } = await newHarness('kimi-sdk-archive-missing');
    try {
      await harness.createSession({ id: 'ses_missing_probe', workDir });

      const rejection = await harness
        .setSessionArchived('ses_does_not_exist', true)
        .catch((error: unknown) => error);
      expect(rejection).toMatchObject({
        name: 'KimiError',
        code: 'session.not_found',
      } satisfies Partial<KimiError>);
    } finally {
      await harness.close();
    }
  });

  it('refuses to archive a session with a running turn and keeps it listed', async () => {
    const { harness, homeDir, workDir } = await newHarness('kimi-sdk-archive-busy');
    try {
      await writeFakeModelConfig(homeDir);
      const session = await harness.createSession({ id: 'ses_archive_busy', workDir });
      const started = waitForSDKEvent(session, (event) => event.type === 'turn.started');
      const ended = waitForSDKEvent(session, (event) => event.type === 'turn.ended');

      await session.prompt('keep this turn running');
      await started;

      const rejection = await harness
        .setSessionArchived(session.id, true)
        .catch((error: unknown) => error);
      expect(rejection).toMatchObject({
        name: 'KimiError',
        code: 'session.busy',
      } satisfies Partial<KimiError>);
      expect(await idsOf(harness, workDir)).toContain('ses_archive_busy');

      await session.cancel();
      await ended;
    } finally {
      await harness.close();
    }
  });
});

async function writeFakeModelConfig(homeDir: string): Promise<void> {
  await writeFile(
    join(homeDir, 'config.toml'),
    `
default_model = "fake-model"

[providers.local]
type = "kimi"
base_url = "https://example.test/v1"
api_key = "sk-test"

[models.fake-model]
provider = "local"
model = "fake-model"
max_context_size = 1000
`,
    'utf-8',
  );
}

function waitForAbort(signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted === true) return Promise.resolve();
  return new Promise((resolve) => {
    signal?.addEventListener('abort', () => {
      resolve();
    }, { once: true });
  });
}

function throwAbortError(): never {
  throw new DOMException('The operation was aborted.', 'AbortError');
}
