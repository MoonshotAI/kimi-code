import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Plan the parser before we start.';

scenario(
  'keeps the first message in the input while the product asks the user to sign in, and sends it once after they sign in',
  {
    kimiAccount: true,
    onlyOn: ['desktop', 'web'],
    reason:
      'Only Desktop and Web hold a message the user already sent behind a sign-in dialog; the terminal UI asks for /login at start and kimi acp answers session/new with authRequired before there is a message.',
  },
  async ({ product, model, kimi, configure }) => {
    model.script(say('Signed in; here is the plan.'));
    await configure((config) => ({ ...config, defaultModel: undefined, models: undefined, providers: undefined }));
    await product.restart();

    await product.sendWithoutSignIn(FIRST);
    expect(model.requests('main'), '要求登录时一个请求都没发').toHaveLength(0);

    await product.signIn();
    await product.submit(FIRST);
    await product.waitIdle();
    await product.expectReply('Signed in; here is the plan.');

    const requests = model.requests('main');
    expect(requests, '登录后这条消息只发了一次').toHaveLength(1);
    expect(requests[0]?.userTextsSinceReply, '模型收到的是用户登录前写好的那段文字').toEqual([FIRST]);
    expect(requests[0]?.view.model, '登录后用的是账号给的模型').toBe(kimi.modelName);
  },
);
