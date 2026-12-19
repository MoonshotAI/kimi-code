import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'stops a sign-in the user cancelled, so approving it later in the browser does not sign them in, and signs in on the next try',
  {
    kimiAccount: true,
    except: {
      web: 'The browser that shows kimi web opens the verification page itself and the fake account approves it on load, so the user cannot cancel before the browser step.',
      acp: 'With a model configured, kimi acp never answers session/new with authRequired, so the editor offers no sign-in to cancel.',
    },
  },
  async ({ product, model, kimi }) => {
    model.script(say('Still on the configured model.'), say('Signed in after cancelling.'));

    await product.signIn('cancelled');
    const [cancelled] = kimi.signIns();
    expect(cancelled?.state, '取消发生在用户打开验证页之前').toBe('pending');
    kimi.approveCancelledSignIn(cancelled?.userCode ?? '');

    await product.send('Are you still there?');
    await product.waitIdle();
    await product.expectReply('Still on the configured model.');
    expect(kimi.requests('model'), '取消之后用户虽在浏览器里点了同意，产品也没有登录、没有拿令牌去找账号的模型').toHaveLength(0);

    await product.signIn();
    await product.send('And now?');
    await product.waitIdle();
    await product.expectReply('Signed in after cancelling.');

    expect(kimi.signIns().map((signIn) => signIn.state), '取消的那次登录一直没被产品取走令牌，第二次登录成功').toEqual(['approved', 'signed-in']);
    expect(kimi.requests('device-authorization'), '两次登录各要了一个验证码').toHaveLength(2);
  },
);
