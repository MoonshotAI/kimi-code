import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'refreshes an access token the account no longer accepts, and answers without asking the user to sign in again',
  { kimiAccount: 'only' },
  async ({ product, model, kimi }) => {
    model.script(say('Before the token expired.'), say('After the token expired.'));

    await product.signIn();
    await product.send('First question.');
    await product.waitIdle();
    await product.expectReply('Before the token expired.');
    const firstToken = kimi.accessToken;

    kimi.expireAccessToken();
    await product.send('Second question.');
    await product.waitIdle();
    await product.expectReply('After the token expired.');

    expect(model.requests('main'), '令牌过期前后，两条消息各请求模型一次').toHaveLength(2);
    expect(kimi.signIns(), '令牌过期后无需重新登录').toHaveLength(1);
    expect(kimi.requests('refresh'), '旧令牌失效后只刷新一次').toHaveLength(1);
    expect(kimi.accessToken, '刷新后换用了新的访问令牌').not.toBe(firstToken);
    expect(kimi.requests('model').at(-1)?.accessToken, '最后一次模型请求带着刷新后的令牌').toBe(kimi.accessToken);
  },
);
