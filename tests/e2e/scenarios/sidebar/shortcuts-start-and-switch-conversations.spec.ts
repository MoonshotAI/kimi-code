import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'starts a conversation, moves to the one next to it and finds an older one, all with the keyboard',
  { onlyOn: ['desktop'], reason: 'A browser keeps the keys for a new window and for switching tabs to itself, so the product offers them only in the app window.' },
  async ({ product, model }) => {
    model.script(say('Boil the water.'), say('Steep for three minutes.'), say('Pour it slowly.'), say('Use a kettle.'));
    await product.send('How do I make tea?');
    await product.waitIdle();
    await product.newSessionByKey();
    await product.send('How long does it steep?');
    await product.waitIdle();
    await product.newSessionByKey();
    await product.send('How do I pour it?');
    await product.waitIdle();
    await product.expectReply('Pour it slowly.');

    await product.switchSessionByKey('next', 'How long does it steep?');
    await product.expectReply('Steep for three minutes.');
    await product.switchSessionByKey('previous', 'How do I pour it?');
    await product.expectReply('Pour it slowly.');
    await product.searchSession('make tea', 'How do I make tea?', 'keyboard');
    await product.expectReply('Boil the water.');
    await product.send('What do I need?');
    await product.waitIdle();
    await product.expectReply('Use a kettle.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.texts('assistant')), '用按键新建的会话都从空白开始，追问接在找到的那个会话后面').toEqual([[], [], [], ['Boil the water.']]);
  },
);
