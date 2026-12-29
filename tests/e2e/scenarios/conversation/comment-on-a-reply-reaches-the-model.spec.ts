import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'sends the comment the user writes on a selected part of a reply together with the quoted text',
  { onlyOn: ['desktop', 'web'], reason: 'These clients offer Comment when selecting an answer.' },
  async ({ product, model }) => {
    const comment = 'Is this one seaworthy?';
    model.script(say('Juniper\n\nOak'), say('Yes, since the spring refit.'));
    await product.send('List the two ships.');
    await product.waitIdle();
    await product.expectReply('Oak');
    await product.commentOnReply('Juniper', comment);
    await product.waitIdle();
    await product.expectReply('Yes, since the spring refit.');
    const sent = model.requests('main')[1]?.userTextsSinceReply;
    expect(sent, '选中的船名和评论合成一条消息').toHaveLength(1);
    expect(sent?.[0]?.split('\n').filter((line) => line.trim() !== ''), '模型先看到引用的原文，再看到用户的评论，没有别的内容').toEqual(['> Juniper', comment]);
  },
);
