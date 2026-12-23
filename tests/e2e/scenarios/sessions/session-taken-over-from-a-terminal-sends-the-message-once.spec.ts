import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Get ready to sail.';
const SAIL = 'Set the sails.';
const ASK = 'Where are we going?';
const NEXT = 'How long does it take?';

scenario(
  'takes a session over from another terminal once its reply is done, sends the waiting message once after that reply, and carries on',
  {
    onlyOn: ['tui', 'web'],
    reason:
      'kimi acp has no "Session in use" prompt to take a session over from. Desktop hides sessions that kimi in a terminal creates until the user imports them, and it shares these dialogs with Web.',
  },
  async ({ product, model, secondTerminal, idleSessionsReleased }) => {
    model.script(say('Ready to sail.'), held('sail', say('The sails are set.')), say('To the island.'), say('Two hours.'));
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await idleSessionsReleased();
    await product.restart();
    await product.expectTranscript('Ready to sail.');
    await idleSessionsReleased();
    await terminal.send(SAIL);
    await model.hold('sail').reached();

    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.retryStillInUse();
    model.hold('sail').release();
    await terminal.waitIdle();
    await terminal.expectReply('The sails are set.');
    await idleSessionsReleased();
    await product.takeOver();
    await product.waitIdle();
    await product.expectReply('To the island.');
    await product.expectTranscript('The sails are set.');
    await product.send(NEXT);
    await product.waitIdle();
    await product.expectReply('Two hours.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.userTextsSinceReply), '每条消息只发一次').toEqual([[FIRST], [SAIL], [ASK], [NEXT]]);
    expect(requests[3]?.texts('assistant'), '接管后的历史带着对方最后写完的回答').toEqual(['Ready to sail.', 'The sails are set.', 'To the island.']);
  },
);
