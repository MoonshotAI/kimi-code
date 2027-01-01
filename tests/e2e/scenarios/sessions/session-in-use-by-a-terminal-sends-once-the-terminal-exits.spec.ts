import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'Get ready to build.';
const BUILD = 'Start the long build.';
const ASK = 'Anything else?';

scenario(
  'says the session is in use while kimi in another terminal runs it, and sends the message with that terminal’s work once it exits',
  {
    onlyOn: ['tui'],
    reason:
      'Terminal sends into an occupied session and takes over from the single prompt once the holder exits. Windows now open the occupied session read-only with the composer hidden and a takeover/reload banner instead (opening-an-in-use-session-hides-the-composer-and-takes-over-from-the-banner).',
  },
  async ({ product, model, secondTerminal }) => {
    model.script(say('Ready to build.'), held('build', say('Build finished.')), say('Nothing else.'));

    const terminal = await secondTerminal();
    await terminal.send(FIRST);
    await terminal.waitIdle();
    await terminal.expectReply('Ready to build.');
    await terminal.send(BUILD);
    await model.hold('build').reached();

    await product.restart();
    await product.expectTranscript(BUILD);
    await product.sendWhileInUse(ASK, 'Kimi Code CLI');

    model.hold('build').release();
    await terminal.waitIdle();
    await terminal.expectReply('Build finished.');
    await terminal.exit();

    await product.takeOver();
    await product.waitIdle();
    await product.expectReply('Nothing else.');
    await product.expectTranscript('Build finished.');

    const requests = model.requests('main');
    expect(requests, '另一个终端两次、这边一次：三个请求').toHaveLength(3);
    expect(requests[2]?.userTextsSinceReply, '对方退出后接管发出的是这边写的那条消息，只发一次').toEqual([ASK]);
    expect(requests[2]?.texts('user').filter((text) => text === FIRST || text === BUILD), '对方退出后接管发出的请求带着另一个终端的两条提问').toEqual([FIRST, BUILD]);
    expect(requests[2]?.texts('assistant'), '对方退出后接管发出的请求带着另一个终端那边的回答，包括被占用期间才写完的那条').toEqual(['Ready to build.', 'Build finished.']);
  },
);
