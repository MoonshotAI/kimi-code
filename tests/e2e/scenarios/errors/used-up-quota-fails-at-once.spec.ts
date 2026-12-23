import { httpError, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('says at once that the account has run out of balance, without retrying, and answers again after a top-up', {}, async ({ product, model }) => {
  const reason = 'Account balance is insufficient. Please recharge your account.';
  model.script(httpError(429, { type: 'exceeded_current_quota_error', message: reason }), say('The release is ready.'));

  await product.send('Is the release ready?');
  await product.waitIdle();
  await product.expectError(reason);
  expect(model.requests('main').map((request) => request.state), '余额不足时重试没有用，只请求一次').toEqual(['failed']);

  await product.send('And now?');
  await product.waitIdle();
  await product.expectReply('The release is ready.');
  expect(model.requests('main'), '充值后的下一条消息正常完成').toHaveLength(2);
});
