import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'gives a message back to the input when the network drops while the user steers a running turn, and sends it once afterwards',
  { onlyOn: ['web'], reason: 'Only the page reaches its running turn over a network that can drop.' },
  async ({ product, model }) => {
    const first = 'Draft the release notes.';
    const addition = 'Mention the new export button.';
    model.script(held('drafting', say(['The notes ', 'are drafted.']), 1), say('Added the export button.'));
    await product.send(first);
    await model.hold('drafting').reached();
    await product.steerOffline(addition);
    model.hold('drafting').release();
    await product.waitIdle();
    await product.expectReply('The notes are drafted.');
    await product.expectComposer(addition);
    expect(model.requests('main'), '没发出去的消息没有到模型').toHaveLength(1);

    await product.submit(addition);
    await product.waitIdle();
    await product.expectReply('Added the export button.');
    const requests = model.requests('main');
    expect(requests, '网络恢复后只发出一次').toHaveLength(2);
    expect(requests[1]?.userTextsSinceReply, '模型收到用户原来写的内容').toEqual([addition]);
  },
);
