import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Get ready to bake.';
const BAKE = 'Bake the bread.';
const ASK = 'Is it done?';

scenario(
  'keeps the message in the input when the user cancels the in-use prompt, then takes the session over later and sends it once',
  {
    onlyOn: ['web'],
    reason:
      'cancelBusySend() is a window interaction, and Desktop hides sessions that kimi in a terminal creates until the user imports them.',
  },
  async ({ product, model, secondTerminal, idleSessionsReleased }) => {
    model.script(say('Ready to bake.'), held('bake', say('The bread is baked.')), say('It is done.'));
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await terminal.send(BAKE);
    await model.hold('bake').reached();

    await product.restart();
    await product.expectTranscript(BAKE);
    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.cancelBusySend();
    await product.expectComposer(ASK);

    model.hold('bake').release();
    await terminal.waitIdle();
    await idleSessionsReleased();

    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.retryStillInUse();
    await product.takeOver();
    await product.waitIdle();
    await product.expectReply('It is done.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.userTextsSinceReply), '同一条消息取消后又接管，只发出一次').toEqual([[FIRST], [BAKE], [ASK]]);
    expect(requests[2]?.texts('assistant'), '带着对方写完后释放的回答').toEqual(['Ready to bake.', 'The bread is baked.']);
  },
);
