import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Get ready to sail.';
const SAIL = 'Set the sails.';
const ASK = 'Where are we going?';
const NEXT = 'How long does it take?';

scenario(
  'takes a session over from another terminal once its reply is done, sends the waiting message once after that reply, and carries on',
  {
    onlyOn: ['tui'],
    reason: 'The terminal UI takes over from its single occupied prompt; the Web window covers the same handoff from its read-only banner below.',
  },
  async ({ product, model, secondTerminal, idleSessionsReleased }) => {
    model.script(say('Ready to sail.'), held('sail', say('The sails are set.')), say('To the island.'), say('Two hours.'));
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await product.restart();
    await product.expectTranscript('Ready to sail.');
    await idleSessionsReleased();
    await terminal.send(SAIL);
    await model.hold('sail').reached();

    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    model.hold('sail').release();
    await terminal.waitIdle();
    await terminal.expectReply('The sails are set.');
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

scenario(
  'resends the rolled-back window message once from the read-only banner after the terminal finishes its reply',
  {
    serverMessagesCanBeHeld: true,
    onlyOn: ['web'],
    reason: 'Holding server push frames lets the window press Send while the terminal holds the lock, before the window turns read-only.',
  },
  async ({ product, model, secondTerminal, idleSessionsReleased }) => {
    model.script(say('Ready to sail.'), held('sail', say('The sails are set.')), say('To the island.'), say('Two hours.'));
    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await product.restart();
    await product.expectTranscript('Ready to sail.');
    await idleSessionsReleased();

    await product.holdServerMessages();
    await terminal.send(SAIL);
    await model.hold('sail').reached();
    await product.sendWhileInUse(ASK, 'Kimi Code CLI');
    await product.releaseServerMessages();

    model.hold('sail').release();
    await terminal.waitIdle();
    await terminal.expectReply('The sails are set.');
    await product.takeOver();
    await product.waitIdle();
    await product.expectReply('To the island.');
    await product.expectTranscript('The sails are set.');
    await product.send(NEXT);
    await product.waitIdle();
    await product.expectReply('Two hours.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.userTextsSinceReply), '点横幅接管自动续发恰好一次，后续追问也只发一次').toEqual([[FIRST], [SAIL], [ASK], [NEXT]]);
    expect(requests[3]?.texts('assistant'), '接管后的历史带着对方最后写完的回答').toEqual(['Ready to sail.', 'The sails are set.', 'To the island.']);
  },
);
