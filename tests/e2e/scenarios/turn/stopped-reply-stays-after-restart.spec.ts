import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps a reply the user stopped, and its stopped mark, after the user restarts the product',
  {
    except: {
      acp: 'An editor learns that a turn stopped only from the cancelled stop reason of its prompt; a session/load replay carries no trace of the stop to check after the restart.',
    },
  },
  async ({ product, model }) => {
    const prompt = 'Estimate the downtime.';
    const partial = 'Downtime is about five';
    const followUp = 'Give me a number.';
    model.script(held('mid-reply', say([partial, ' minutes, maybe ten.']), 1), say('Five minutes.'));

    await product.send(prompt);
    await model.hold('mid-reply').reached();
    await product.expectReply(partial);
    await product.stop();
    await product.waitIdle();
    model.hold('mid-reply').release();
    await product.expectStopped();

    await product.restart();
    await product.expectReply(partial);
    await product.expectAbsent('maybe ten');
    await product.expectStopped();
    await product.expectTranscript(prompt);

    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply('Five minutes.');
    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '被停止的请求被产品取消，重启后的追问正常完成').toEqual(['aborted', 'finished']);
    expect(requests[1]?.texts('user').filter((text) => text.includes(prompt)), '重启后的上下文只保留一次被停止回合的提示').toHaveLength(1);
    expect(requests[1]?.userTextsSinceReply.at(-1), '重启后新问题作为最新提示交给模型').toBe(followUp);
  },
);
