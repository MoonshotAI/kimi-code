import { held, httpError, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('retries a request the model service could not serve for now, says so until the answer comes, and completes the turn', {}, async ({ product, model }) => {
  const prompt = 'Summarise the project status.';
  model.script(httpError(503, { message: 'The example service is not ready yet.', retryAfterSeconds: 1 }), held('second request', say('The project is on track.')));

  await product.send(prompt);
  await model.hold('second request').reached();
  await product.expectRetrying(2, { still: true });
  model.hold('second request').release();
  await product.waitIdle();

  const requests = model.requests('main');
  expect(requests.map((request) => request.state), '模型返回 503 后自动重试并完成').toEqual(['failed', 'finished']);
  expect(requests[1]?.userTextsSinceReply, '自动重试时用户消息保持不变').toEqual(requests[0]?.userTextsSinceReply);
  expect(requests[1]?.userTextsSinceReply, '自动重试只带着原问题，不添加新消息').toEqual([prompt]);
  await product.expectReply('The project is on track.');
});
