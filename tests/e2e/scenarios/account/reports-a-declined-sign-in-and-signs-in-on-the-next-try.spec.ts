import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'tells the user a sign-in they declined in the browser was cancelled, stays signed out, and signs in on the next try',
  { kimiAccount: 'only' },
  async ({ product, model, kimi }) => {
    model.script(say('Signed in on the second try.'));
    kimi.declineNextSignIn();

    await product.signIn('declined');
    expect(kimi.signIns().map((signIn) => signIn.state), '用户在验证页上拒绝了第一次登录').toEqual(['denied']);
    expect(kimi.requests('model'), '登录被拒之后，产品没有拿任何令牌去找账号的模型').toHaveLength(0);

    await product.signIn();
    await product.send('Hello after the retry.');
    await product.waitIdle();
    await product.expectReply('Signed in on the second try.');

    expect(kimi.signIns().map((signIn) => signIn.state), '第二次登录成功，被拒的那次仍记为拒绝').toEqual(['denied', 'signed-in']);
    expect(model.requests('main').map((request) => request.view.model), '重试登录后，请求用的是账号给的模型').toEqual([kimi.modelName]);
    expect([...new Set(kimi.requests('model').map((request) => request.accessToken))], '模型请求只带第二次登录发的令牌').toEqual([kimi.accessToken]);
  },
);
