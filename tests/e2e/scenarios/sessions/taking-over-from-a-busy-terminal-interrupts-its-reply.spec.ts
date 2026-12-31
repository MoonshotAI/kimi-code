import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Get ready to paint.';
const PAINT = 'Paint the fence.';
const ASK = 'Which color is it?';
const AGAIN = 'Paint the gate too.';

scenario(
  'takes over a session while the other terminal is still replying, interrupts that reply, and carries on from the new client',
  {
    onlyOn: ['tui'],
    reason:
      'Terminal sends into an occupied session and answers the prompt. Windows now see the occupied session read-only on open and take over from the banner instead (opening-an-in-use-session-hides-the-composer-and-takes-over-from-the-banner).',
  },
  async ({ product, model, secondTerminal }) => {
    model.script(say('Ready to paint.'), held('paint', say('The fence is painted.')), say('It is blue.'), say('The gate is painted.'));
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await terminal.send(PAINT);
    await model.hold('paint').reached();

    await product.restart();
    await product.expectTranscript(PAINT);
    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.retryStillInUse();
    await product.takeOver();
    await product.waitIdle();
    await product.expectReply('It is blue.');

    await product.send(AGAIN);
    await product.waitIdle();
    await product.expectReply('The gate is painted.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.userTextsSinceReply), '被中断的回合没有回复，接管端的两条消息各发一次').toEqual([[FIRST], [PAINT], [PAINT, ASK], [AGAIN]]);
    expect(requests[1]?.state, '对方未完成的回复被接管打断').toBe('aborted');
    expect(requests[3]?.texts('assistant'), '接管端接着聊时历史完整').toEqual(['Ready to paint.', 'It is blue.']);
  },
);
