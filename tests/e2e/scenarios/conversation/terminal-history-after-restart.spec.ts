import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'walks both ways through terminal input history after a restart and sends only the selected prompt',
  { onlyOn: ['tui'], reason: 'The terminal keeps submitted commands and prompts in the working directory’s input history.' },
  async ({ product, model }) => {
    const older = 'Check shipment A.';
    const newer = 'Check shipment B.';
    model.script(say('Arrived.'), say('In transit.'), say('Now delivered.'));
    await product.send(older);
    await product.waitIdle();
    await product.send(newer);
    await product.waitIdle();
    await product.restart();
    await product.recallPrevious();
    await product.expectComposer('/exit');
    await product.recallPrevious();
    await product.expectComposer(newer);
    await product.recallPrevious();
    await product.expectComposer(older);
    await product.recallNext();
    await product.expectComposer(newer);
    await product.submit(newer);
    await product.waitIdle();
    await product.expectReply('Now delivered.');
    const requests = model.requests('main');
    expect(requests, '浏览历史不会发送消息，重启后只提交了一次').toHaveLength(3);
    expect(requests[2]?.userTextsSinceReply, '按下键选中的较新提示完整送达，未提交退出命令或旧提示').toEqual([newer]);
  },
);
