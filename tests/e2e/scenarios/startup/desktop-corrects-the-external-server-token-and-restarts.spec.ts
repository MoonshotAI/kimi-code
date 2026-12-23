import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'asks again for a rejected external server token and resumes after a Desktop restart without another prompt',
  { onlyOn: ['desktop'], reason: 'Desktop can use a separate server with no token in the app home.', serverToken: 'corrected' },
  async ({ product, model }) => {
    const question = 'Which shipment is next?';
    const answer = 'The next shipment is Juniper.';
    const followUp = 'Where will it arrive?';
    model.script(say(answer), say('At the north pier.'));
    await product.send(question);
    await product.waitIdle();
    await product.expectReply(answer);

    await product.restart();
    await product.expectTranscript(question);
    await product.expectReply(answer);
    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply('At the north pier.');
    const requests = model.requests('main');
    expect(requests, '改正令牌后两次提问各发送一次，重启没有重发').toHaveLength(2);
    expect(requests[1]?.texts('assistant'), '同一外部服务仍有重启前的答复').toEqual([answer]);
    expect(requests[1]?.userTextsSinceReply, '重启后只有新问题').toEqual([followUp]);
  },
);
