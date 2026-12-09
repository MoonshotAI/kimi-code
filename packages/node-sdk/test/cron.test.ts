import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';

import { createKimiHarness, type KimiHarness, type Session } from '#/index';

import { TEST_IDENTITY } from './test-identity';

describe('cron task management', () => {
  let homeDir: string;
  let workDir: string;
  let harness: KimiHarness;
  let session: Session;

  beforeAll(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-cron-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-cron-work-'));
    harness = createKimiHarness({ homeDir, identity: TEST_IDENTITY });
    await harness.setConfig({
      providers: {
        local: { type: 'kimi', baseUrl: 'https://model.example.test/v1', apiKey: 'sk-test' },
      },
      models: {
        'fake-model': {
          provider: 'local',
          model: 'fake-model',
          maxContextSize: 262144,
        },
      },
      defaultModel: 'fake-model',
    });
    session = await harness.createSession({ id: 'ses_cron', workDir, permission: 'yolo' });
  }, 60_000);

  afterAll(async () => {
    await harness.close().catch(() => undefined);
    await rm(homeDir, { recursive: true, force: true, maxRetries: 25, retryDelay: 50 }).catch(
      () => undefined,
    );
    await rm(workDir, { recursive: true, force: true, maxRetries: 25, retryDelay: 50 }).catch(
      () => undefined,
    );
  });

  it('creates a task and returns its prompt in the listing', async () => {
    const created = await session.createCronTask({
      cron: '*/5 * * * *',
      prompt: 'check the build',
    });
    expect(created.prompt).toBe('check the build');
    expect(created.cron).toBe('*/5 * * * *');
    const listed = await session.getCronTasks();
    expect(listed.tasks).toHaveLength(1);
    expect(listed.tasks[0]).toMatchObject({
      id: created.id,
      cron: '*/5 * * * *',
      prompt: 'check the build',
      recurring: true,
    });
    expect(await session.deleteCronTask(created.id)).toBe(true);
  });

  it('deletes a task and reports whether it existed', async () => {
    const created = await session.createCronTask({
      cron: '0 9 * * 1',
      prompt: 'weekly check',
      recurring: false,
    });
    expect(await session.deleteCronTask(created.id)).toBe(true);
    expect((await session.getCronTasks()).tasks).toHaveLength(0);
    expect(await session.deleteCronTask(created.id)).toBe(false);
  });

  it('rejects an invalid cron expression before creating a task', async () => {
    const before = (await session.getCronTasks()).tasks.length;
    const error = await session
      .createCronTask({ cron: 'not a cron', prompt: 'never' })
      .catch((error: unknown) => error);
    expect(error).toBeInstanceOf(Error);
    expect((error as { code?: string }).code).toBe('cron.expression_invalid');
    expect((await session.getCronTasks()).tasks).toHaveLength(before);
  });
});
