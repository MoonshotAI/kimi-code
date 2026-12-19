import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'adds just the selected part of a reply to the next question and keeps it after reopening',
  { onlyOn: ['desktop', 'web'], reason: 'These clients offer Add to chat when selecting an answer.' },
  async ({ product, model }) => {
    const question = 'Which pier serves it?';
    model.script(say('Juniper\n\nOak'), say('Pier seven.'), say('Berth two.'));
    await product.send('List the two ships.');
    await product.waitIdle();
    await product.expectReply('Oak');
    await product.quoteReply('Juniper', question);
    await product.waitIdle();
    await product.expectReply('Pier seven.');
    const sent = model.requests('main')[1]?.userTextsSinceReply;
    expect(sent, '第二轮只发送选中的船名和用户的追问').toEqual([`> Juniper\n\n\n${question}`]);
    await product.restart();
    await product.expectTranscript(question);
    await product.send('Which berth?');
    await product.waitIdle();
    await product.expectReply('Berth two.');
    expect(model.requests('main').map(r => r.userTextsSinceReply), '重开后没有重复发送引用').toEqual([['List the two ships.'], sent, ['Which berth?']]);
    expect(model.requests('main')[2]?.texts('user').filter(text => !text.startsWith('<system-reminder>')), '重开后历史仍含原引用一次').toEqual(['List the two ships.', sent![0], 'Which berth?']);
  },
);
