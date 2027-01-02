import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Get ready to paint.';
const PAINT = 'Paint the fence.';
const ASK = 'Which color is it?';
const AGAIN = 'Paint the gate too.';

scenario(
  'refuses to hand over a session while the other terminal is replying, says why, gives the message back, and lets that terminal finish and carry on',
  {
    onlyOn: ['tui', 'web'],
    reason:
      'kimi acp has no "Session in use" prompt to take a session over from. Desktop hides sessions that kimi in a terminal creates until the user imports them, and it shares these dialogs with Web.',
  },
  async ({ product, model, secondTerminal }) => {
    model.script(say('Ready to paint.'), held('paint', say('The fence is painted.')), say('The gate is painted.'));
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await terminal.send(PAINT);
    await model.hold('paint').reached();

    await product.restart();
    await product.expectTranscript(PAINT);
    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.retryStillInUse();
    await product.takeOver({ refusedBecause: 'is running a turn right now' });
    await product.expectComposer(ASK);

    model.hold('paint').release();
    await terminal.waitIdle();
    await terminal.expectReply('The fence is painted.');
    await terminal.send(AGAIN);
    await terminal.waitIdle();
    await terminal.expectReply('The gate is painted.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.userTextsSinceReply), '被拒绝的消息没有发给模型，对方的三条各发一次').toEqual([[FIRST], [PAINT], [AGAIN]]);
    expect(requests[2]?.texts('assistant'), '对方接着聊时历史完整').toEqual(['Ready to paint.', 'The fence is painted.']);
  },
);
