import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'signs a new install in to a Kimi account, chats with the model the account offers, and stays signed in after a restart',
  { kimiAccount: 'only' },
  async ({ product, model, kimi }) => {
    model.script(say('Hello from your Kimi plan.'), say('Still signed in.'));

    await product.signIn();
    await product.send('Hi there');
    await product.waitIdle();
    await product.expectReply('Hello from your Kimi plan.');

    await product.restart();
    await product.send('Are you still there?');
    await product.waitIdle();
    await product.expectReply('Still signed in.');

    const requests = model.requests('main');
    expect(requests, '登录后和重启后各请求模型一次').toHaveLength(2);
    expect(requests.map((request) => request.view.model), '重启前后都使用账号提供的模型').toEqual([kimi.modelName, kimi.modelName]);
    expect(requests[1]?.texts('user').join('\n'), '重启后模型仍收到之前的用户消息').toContain('Hi there');
    expect(kimi.signIns(), '重启后无需再次登录账号').toHaveLength(1);
    expect([...new Set(kimi.requests('model').map((request) => request.accessToken))], '所有模型请求都使用本次登录的令牌').toEqual([kimi.accessToken]);
  },
);
