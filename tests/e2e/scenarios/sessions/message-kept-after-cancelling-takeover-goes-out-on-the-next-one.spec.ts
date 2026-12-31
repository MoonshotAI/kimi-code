import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Get ready to bake.';
const BAKE = 'Bake the bread.';
const ASK = 'Is it done?';

scenario(
  'keeps the draft when the user abandons the pending resend, then takes the session over later without resending until the user submits it once',
  {
    serverMessagesCanBeHeld: true,
    onlyOn: ['web'],
    reason: 'Holding server push frames lets the window press Send into the occupied session before it turns read-only.',
  },
  async ({ product, model, secondTerminal, idleSessionsReleased }) => {
    model.script(say('Ready to bake.'), held('bake', say('The bread is baked.')), say('It is done.'));
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await idleSessionsReleased();

    await product.restart();
    await product.expectTranscript('Ready to bake.');
    await idleSessionsReleased();

    await product.holdServerMessages();
    await terminal.send(BAKE);
    await model.hold('bake').reached();

    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.releaseServerMessages();
    await product.reloadPage();
    await product.expectSessionInUse('Kimi Code CLI');
    await product.expectComposer(ASK);

    await product.takeOverHere();
    await product.expectComposer(ASK);
    expect(model.requests('main'), '刷新放弃了自动续发，点接管只拿回会话和草稿，没有擅自发送').toHaveLength(2);

    await product.submit(ASK);
    await product.waitIdle();
    await product.expectReply('It is done.');
    await terminal.waitIdle();

    const requests = model.requests('main');
    expect(requests.map((request) => request.userTextsSinceReply), '同一条草稿放弃续发后接管再手动提交，只发出一次').toEqual([[FIRST], [BAKE], [BAKE, ASK]]);
    expect(requests[1]?.state, '对方未完成的回合被接管打断').toBe('aborted');
    expect(requests[2]?.texts('assistant'), '带着对方已写下的历史').toEqual(['Ready to bake.']);
  },
);
