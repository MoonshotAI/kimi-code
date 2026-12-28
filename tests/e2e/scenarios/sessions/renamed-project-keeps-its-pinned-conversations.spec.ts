import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps a renamed project pinned across a restart and its conversations separate after unpinning',
  { onlyOn: ['desktop', 'web'], reason: 'The project groups and their Pin and Rename commands live in the window sidebar.' },
  async ({ product, model }) => {
    const first = 'Arrange a walking tour';
    const second = 'Book a train seat';
    const name = 'Holiday plans';
    model.script(say('Meet beside the pond.'), say('Coach four.'), say('Meet at noon.'));
    await product.send(first);
    await product.waitIdle();
    await product.newSession();
    await product.send(second);
    await product.waitIdle();
    await product.renameProject('workspace', name);
    await product.setProjectPinned(name, true);
    await product.restart();
    await product.expectReply('Coach four.');
    await product.setProjectPinned(name, false);
    await product.expectSessions([first, second]);
    await product.openSession(first);
    await product.expectReply('Meet beside the pond.');
    await product.send('When should I arrive?');
    await product.waitIdle();
    await product.expectReply('Meet at noon.');
    const requests = model.requests('main');
    expect(requests, '改项目名、置顶、重开和取消置顶都没有重放用户请求').toHaveLength(3);
    expect(requests[2]?.texts('user'), '原项目里的第一场对话保留原问题').toContain(first);
    expect(requests[2]?.texts('user'), '回到第一场对话后没有第二场的问题').not.toContain(second);
    expect(requests[2]?.texts('assistant'), '第一场对话只携带自己的原回答').toEqual(['Meet beside the pond.']);
  },
);
