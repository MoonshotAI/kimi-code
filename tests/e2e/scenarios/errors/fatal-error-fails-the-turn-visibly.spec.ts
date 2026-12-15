import { httpError, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('shows a request the model service refused as a failed turn, and answers the next message', {}, async ({ product, model }) => {
  const prompt = 'Summarise the project status.';
  const followUp = 'Try once more.';
  const refusal = 'The example service refused this request.';
  model.script(httpError(400, { message: refusal }), say('The project is on track.'));

  await product.send(prompt);
  await product.waitIdle();
  await product.expectError(refusal);
  expect(model.requests('main').map((request) => request.state), '模型返回 400 后请求失败且不重试').toEqual(['failed']);

  await product.send(followUp);
  await product.waitIdle();

  const requests = model.requests('main');
  expect(requests.map((request) => request.state), '失败后用户的新消息可以正常完成').toEqual(['failed', 'finished']);
  expect(requests[1]?.userTextsSinceReply, '失败的问题随下一条用户消息一起交给模型').toEqual([prompt, followUp]);
  await product.expectReply('The project is on track.');
});
