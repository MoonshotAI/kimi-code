import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'tells the user why it cannot open a session a newer release wrote, and keeps working in a new session',
  { newerReleaseSession: 'Plan the migration.' },
  async ({ product, model, newerReleaseSession }) => {
    model.script(say('Hello.'), say('Still here.'));

    await product.newSession();
    await product.send('Say hello.');
    await product.waitIdle();
    await product.expectReply('Hello.');

    await product.openBrokenSession(newerReleaseSession.title, newerReleaseSession.problem);

    await product.newSession();
    await product.send('Are you there?');
    await product.waitIdle();
    await product.expectReply('Still here.');
    const requests = model.requests('main');
    expect(requests, '打不开的会话没有发出请求，两次提问各发一个').toHaveLength(2);
    expect(requests[1]?.texts('user'), '新会话的请求只带这次的提问').not.toContain('Say hello.');
  },
);
