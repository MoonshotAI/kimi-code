import { held, say } from '@moonshot-ai/testkit/model';

import { expect, HELD_CLOSE, holdNextClose, scenario } from '../../support/scenario';

scenario(
  'keeps a session with the terminal that took it over when the window reopens it while the terminal still reads it again',
  {
    onlyOn: ['web'],
    reason: 'Only a window reopens a session on its own, and Desktop shares this code with Web.',
    config: HELD_CLOSE,
  },
  async ({ product, model, workspace, secondTerminal, idleSessionsReleased, sessionInUse }) => {
    model.script(say('One.'), held('two', say('Two.')), say('Three.'));
    const terminal = await secondTerminal();
    await terminal.send('First.');
    await terminal.waitIdle();
    await product.resize('tall');
    await product.restart();
    await product.expectTranscript('One.');
    await idleSessionsReleased();
    await product.send('Second.');
    await model.hold('two').reached();
    await terminal.sendWhileInUse('Third.', 'Kimi Code Web');
    await terminal.retryStillInUse();
    model.hold('two').release();
    await product.waitIdle();

    const close = await holdNextClose(workspace);
    const taking = terminal.takeOver();
    taking.catch(() => undefined);
    await close.reached();
    await product.reloadPage();
    await product.expectTranscript('Two.');
    await sessionInUse();
    await close.release();
    await taking;
    await terminal.waitIdle();
    await terminal.expectReply('Three.');

    expect(model.requests('main').map((request) => request.userTextsSinceReply), '窗口在空档里重开会话，终端的消息仍然只发一次').toEqual([['First.'], ['Second.'], ['Third.']]);
  },
);
