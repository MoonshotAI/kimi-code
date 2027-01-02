import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { IAgentLoopService } from '#/agent/loop/loop';
import {
  openTestAgent,
  hostEnvironmentServices,
  useTestkitModel,
  type TestAgentContext,
} from '../../harness';
import {
  reminderTexts,
  runReminderTurn,
} from '../../harness/stateReminders';
import { TEMP_DIR_REMINDER_VARIANT } from '#/agent/environmentBinding/tempDirReminder';

describe('temp_dir reminder', () => {
  const model = useTestkitModel();
  let ctx: TestAgentContext | undefined;
  let homeDir: string;
  let workDir: string;

  beforeEach(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-tmp-dir-home-'));
    workDir = await mkdtemp(join(tmpdir(), 'kimi-tmp-dir-work-'));
  });

  afterEach(async () => {
    await ctx?.dispose();
    ctx = undefined;
    await rm(homeDir, { recursive: true, force: true });
    await rm(workDir, { recursive: true, force: true });
  });

  it('emits once at start and never repeats on later turns', async () => {
    ctx = await openTestAgent(
      { enableSpContextReminders: true },
      { model: model(), cwd: workDir },
      hostEnvironmentServices(homeDir),
    );
    const loop = ctx.get(IAgentLoopService);
    await loop.bindProfile({ profile: DEFAULT_AGENT_PROFILE_NAME, model: 'mock-model' });

    await runReminderTurn(ctx, model(), 'turn 1');
    const first = reminderTexts(ctx, TEMP_DIR_REMINDER_VARIANT);
    expect(first).toHaveLength(1);
    expect(first[0]).toBe(
      '<system-reminder>\n.tmp/ under the working directory is available for storing any temporary files.\n</system-reminder>',
    );

    await runReminderTurn(ctx, model(), 'turn 2');
    expect(reminderTexts(ctx, TEMP_DIR_REMINDER_VARIANT)).toHaveLength(1);
  });
});
