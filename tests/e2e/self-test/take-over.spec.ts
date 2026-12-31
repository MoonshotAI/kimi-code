import { say } from '@moonshot-ai/testkit/model';

import { busyTerminal, expect, selfTest, selfTestCase, TERMINAL_AND_WEB, WEB_WITH_HELD_MESSAGES } from '../support/scenario';

selfTest('takeOver', {
  positive: {
    'sends the terminal message once after the other terminal finished and released the session': selfTestCase(
      { onlyOn: ['tui'], reason: 'The terminal UI takes over from its single prompt once the lock is free.' },
      async (context) => {
        const { product, model, idleSessionsReleased } = context;
        const terminal = await busyTerminal(context);
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        model.hold('busy').release();
        await terminal.waitIdle();
        await idleSessionsReleased();
        model.script(say('Here now.'));
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        expect(model.requests('main').at(-1)?.userTextsSinceReply, '对方退出后接管直接拿锁，消息只发一次').toEqual(['Are you there?']);
      },
    ),
    'interrupts the other terminal from the single prompt and sends the message once': selfTestCase(
      { onlyOn: ['tui'], reason: 'The terminal UI interrupts a replying holder from its single prompt.' },
      async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        model.script(say('Here now.'));
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        await terminal.waitIdle();
        expect(model.requests('main'), '单步接管没有多余重试请求').toHaveLength(3);
        expect(model.requests('main').at(-1)?.userTextsSinceReply, '接管端带着对方未答完的提问和本条消息').toEqual(['Keep working.', 'Are you there?']);
      },
    ),
    'takes over from the window read-only banner and automatically resends the held message once': selfTestCase(
      WEB_WITH_HELD_MESSAGES,
      async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context, () => product.holdServerMessages());
        model.script(say('Here now.'));
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.releaseServerMessages();
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        await terminal.waitIdle();
        expect(model.requests('main'), '横幅接管自动续发一次，没有重复请求').toHaveLength(3);
        expect(model.requests('main')[1]?.state, '对方正在回复的请求被接管打断').toBe('aborted');
        expect(model.requests('main').at(-1)?.userTextsSinceReply, '接管端带着对方未答完的提问和本条消息').toEqual(['Keep working.', 'Are you there?']);
      },
    ),
  },
  negative: {
    'fails without an occupied prompt or pending window resend to answer': {
      ...TERMINAL_AND_WEB,
      run: async ({ product }) => {
        await expect(product.takeOver()).rejects.toThrow('call sendWhileInUse() first');
        await product.expectComposer('');
      },
    },
    'fails after the terminal user cancelled the occupied prompt': selfTestCase(
      { onlyOn: ['tui'], reason: 'cancelBusySend() dismisses the terminal prompt.' },
      async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.cancelBusySend();
        await expect(product.takeOver()).rejects.toThrow('call sendWhileInUse() first');
        await product.expectComposer('Are you there?');
        model.hold('busy').release();
        await terminal.waitIdle();
      },
    ),
    'fails after reloading the window abandoned the pending resend': selfTestCase(
      WEB_WITH_HELD_MESSAGES,
      async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context, () => product.holdServerMessages());
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.releaseServerMessages();
        await product.reloadPage();
        await expect(product.takeOver()).rejects.toThrow('call sendWhileInUse() first');
        await product.expectComposer('Are you there?');
        model.hold('busy').release();
        await terminal.waitIdle();
      },
    ),
  },
});
