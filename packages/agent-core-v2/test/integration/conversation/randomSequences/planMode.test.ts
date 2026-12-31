import { expect, it } from 'vitest';

import { ForkCommand, initialState, PlanModeCommand, PromptCommand, RestartCommand } from './grammar';
import { runSequence, type SequenceConfig } from './runner';

const config: SequenceConfig = { provider: 'kimi', images: false, thinking: false, smallWindow: false, toolLoading: false, hooks: false };
const prompt = new PromptCommand({ toolSteps: [], thinking: false, answers: [] });

it.each([
  ['reopen', new RestartCommand()],
  ['fork', new ForkCommand(true, 0)],
] as const)('communicates the end of plan mode after %s', async (_, restore) => {
  const problems = await runSequence(config, initialState(config), [
    new PlanModeCommand(), prompt, new PlanModeCommand(), restore, prompt, new RestartCommand(), prompt,
  ]);
  expect(problems).toEqual([]);
});
