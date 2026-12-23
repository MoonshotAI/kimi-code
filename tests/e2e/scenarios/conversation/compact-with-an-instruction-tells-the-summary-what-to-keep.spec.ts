import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('passes what the user asked to keep on to the request that writes the summary', {}, async ({ product, model }) => {
  const instruction = 'Keep every file name we agreed on.';
  const summary = 'The user and the agent agreed on parser.ts and emitter.ts.';
  model.script(say('We will use parser.ts and emitter.ts.'), say('Starting with parser.ts.'));
  model.lane('compaction').script(say(summary));

  await product.send('Agree on the file names.');
  await product.waitIdle();
  await product.compact(instruction);

  const [asked, ...others] = model.requests('compaction');
  expect(others, '带要求的手动压缩只发起一次摘要请求').toEqual([]);
  expect(asked?.texts('user').some((text) => text.includes(instruction)), '用户附加的要求交给写摘要的模型').toBe(true);

  await product.send('Start with the first file.');
  await product.waitIdle();
  await product.expectReply('Starting with parser.ts.');
  const next = model.requests('main')[1];
  expect(next?.texts('user').some((text) => text.includes(summary)), '下一回合从摘要接着对话').toBe(true);
  expect(next?.userTextsSinceReply.at(-1), '下一回合的新问题原样交给模型，不混入压缩要求').toBe('Start with the first file.');
});
