import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const LOG = 'The route follows the north bank. '.repeat(9_000);

scenario(
  'says that a message is over the size limit and keeps its text, so the user can shorten it and send it',
  { onlyOn: ['web', 'desktop'], reason: 'Only the graphical clients send a message to the server as one request with a size limit.', clipboard: true },
  async ({ product, model }) => {
    model.script(say('Read the shorter log.'));
    await product.submitPastes(LOG, 10);
    await product.expectNotice('The message exceeds the 8 MB limit');
    expect(model.requests('main'), '超过上限的消息没有交给模型').toHaveLength(0);

    await product.resendFewerPastes(1);
    await product.waitIdle();
    await product.expectReply('Read the shorter log.');
    expect(model.requests('main')[0]?.userTextsSinceReply.join('\n').split('The route follows').length, '缩短后的那一段完整交给模型，删掉的没有带上').toBe(9_001);
  },
);
