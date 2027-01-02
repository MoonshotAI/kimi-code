import { say, withUsage } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

for (const modelName of ['claude-opus-5-5', 'claude-haiku-5-5', 'claude-sonnet-4-6']) {
  scenario(
    `compacts a long conversation when the user asks and answers from the summary, on ${modelName}`,
    { provider: { type: 'anthropic', modelName, capabilities: ['thinking', 'tool_use'], maxContextSize: 1_000_000 } },
    async ({ product, model }) => {
      const summary = 'The user is planning a long release.';
      model.lane('compaction').script(say(summary));
      model.script(withUsage({ input: 500_000, output: 5 }, say('Noted.')), withUsage({ input: 20_000, output: 5 }, say('It ships on Friday.')));

      await product.send('Here is the whole plan.');
      await product.waitIdle();
      await product.expectReply('Noted.');
      await product.compact();
      await product.send('When does it ship?');
      await product.waitIdle();
      await product.expectReply('It ships on Friday.');

      expect(model.requests().map(({ lane, state }) => [lane, state]), '压缩一次就被模型服务接受').toEqual([['main', 'finished'], ['compaction', 'finished'], ['main', 'finished']]);
      expect(model.requests('main')[1]?.texts('user').some((text) => text.includes(summary)), '压缩后从摘要接着回答').toBe(true);
    },
  );
}
