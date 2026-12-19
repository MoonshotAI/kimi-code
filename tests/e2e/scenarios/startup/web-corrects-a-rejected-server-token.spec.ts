import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'asks again after a wrong server token and resumes with the corrected token after reopening the web address',
  {
    onlyOn: ['web'],
    reason: 'The user opens the address printed by kimi web without the token fragment. Desktop normally starts its own server.',
    serverToken: 'corrected',
  },
  async ({ product, model }) => {
    model.script(say('The project is called Atlas.'), say('Atlas is the project we discussed.'));
    await product.send('What is the project called?');
    await product.waitIdle();
    await product.expectReply('The project is called Atlas.');

    await product.restart();
    await product.expectTranscript('The project is called Atlas.');
    await product.send('Which project did we discuss?');
    await product.waitIdle();
    await product.expectReply('Atlas is the project we discussed.');
    const requests = model.requests('main');
    expect(requests, '令牌改正后两轮对话各发出一次，重开没有重发').toHaveLength(2);
    expect(requests[1]?.texts('assistant'), '重新打开无令牌地址后续聊带上了之前的回复').toContain('The project is called Atlas.');
  },
);
