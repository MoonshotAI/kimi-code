import { finishWith, reply, say, think } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('asks again when the model answers with nothing, with thinking only or runs out of output while thinking, and keeps none of it', { provider: { capabilities: ['thinking'] } }, async ({ product, model }) => {
  const prompt = 'Summarise the project status.';
  const unfinished = 'Listing the milestones';
  model.script(reply(), think(unfinished), finishWith('truncated', think(unfinished)), say('The project is on track.'), say('Nothing else is open.'));

  await product.send(prompt);
  await product.waitIdle();
  await product.expectReply('The project is on track.');
  await product.restart();
  await product.send('Anything else?');
  await product.waitIdle();
  await product.expectReply('Nothing else is open.');

  const requests = model.requests('main');
  expect(requests, '三次没有正文的回复各重试一次，追问一次').toHaveLength(5);
  expect(requests.slice(0, 4).map((request) => request.userTextsSinceReply), '重试带着同一个问题').toEqual(Array.from({ length: 4 }, () => [prompt]));
  expect(requests[4]?.texts('assistant'), '历史里只留下有正文的答复').toEqual(['The project is on track.']);
  expect(requests[4]?.rawBody.includes(unfinished), '没有正文的思考不进历史').toBe(false);
});
