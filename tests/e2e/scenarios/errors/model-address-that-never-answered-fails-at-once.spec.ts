import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('fails at once and names the address when nothing has ever answered there', {}, async ({ product, model }) => {
  const answer = 'Now I can hear you.';
  model.script(say(answer));
  const { host } = new URL(model.origin);

  await model.goOffline();
  await product.send('Summarise the release notes.');
  await product.waitIdle();
  await product.expectError(`Cannot connect to ${host}`);

  await model.goOnline();
  await product.send('Try again.');
  await product.waitIdle();
  await product.expectReply(answer);
  expect(model.requests('main').map(({ state }) => state), '地址通了之后，下一条消息正常回答').toEqual(['finished']);
});
