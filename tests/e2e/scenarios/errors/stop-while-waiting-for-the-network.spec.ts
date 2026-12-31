import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'says that it tries again while the model service cannot be reached, stops on request, and answers the next message',
  { onlyOn: ['tui', 'web', 'acp'], reason: 'Desktop shows an attempt too briefly for expectRetrying(). It has the same conversation page as the web.' },
  async ({ product, model }) => {
    const answer = 'I am here again.';
    model.script(say('Hello.'), say(answer));
    await product.send('Hi.');
    await product.waitIdle();

    await model.goOffline();
    await product.send('Announce the release.');
    await product.expectRetrying(3);
    await product.stop();
    await product.waitIdle();

    await model.goOnline();
    await product.send('Are you there?');
    await product.waitIdle();
    await product.expectReply(answer);
    expect(model.requests('main').map(({ state }) => state), '停止之后不再替用户重发，下一条消息正常回答').toEqual(['finished', 'finished']);
  },
);
