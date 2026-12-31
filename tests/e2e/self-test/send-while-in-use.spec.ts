import { held, say } from '@moonshot-ai/testkit/model';

import { busyTerminal, expect, selfTest, selfTestCase, TERMINAL_AND_WEB, WEB_WITH_HELD_MESSAGES } from '../support/scenario';

selfTest('sendWhileInUse', {
  positive: {
    'shows a single occupied prompt in the terminal with Cancel focused and sends nothing': selfTestCase(
      { onlyOn: ['tui'], reason: 'The terminal UI answers an occupied send with one takeover prompt.' },
      async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        expect(model.requests('main'), '终端撞锁时只弹提示，没有发出新请求').toHaveLength(2);
        model.hold('busy').release();
        await terminal.waitIdle();
        await terminal.exit();
        model.script(say('Here now.'));
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
      },
    ),
    'rolls the window message back to the draft and shows the read-only banner without a dialog': selfTestCase(
      WEB_WITH_HELD_MESSAGES,
      async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context, () => product.holdServerMessages());
        model.script(say('Here now.'));
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.releaseServerMessages();
        expect(model.requests('main'), '窗口撞锁回滚乐观消息后没有到达模型').toHaveLength(2);
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        await terminal.waitIdle();
      },
    ),
  },
  negative: {
    'fails when nobody else uses the session, because the message goes out': {
      ...TERMINAL_AND_WEB,
      run: async ({ product, model }) => {
        model.script(say('Nobody else is here.'));
        await expect(product.sendWhileInUse('Are you there?', 'Kimi Code CLI')).rejects.toThrow(
          /^sendWhileInUse\(\) sent "Are you there\?" and the product answered it: it did not say the session is in use by another Kimi Code CLI\./,
        );
        await product.waitIdle();
        await product.expectReply('Nobody else is here.');
      },
    },
    'fails when the terminal prompt names another client than the one using the session': selfTestCase(
      { onlyOn: ['tui'], reason: 'Checks the holder named by the terminal prompt.' },
      async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        await expect(product.sendWhileInUse('Are you there?', 'Kimi Code Desktop')).rejects.toThrow('does not say the session is in use by another Kimi Code Desktop');
        model.hold('busy').release();
        await terminal.waitIdle();
        await terminal.exit();
        model.script(say('Here now.'));
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
      },
    ),
    'fails when the window banner names another client than the one using the session': selfTestCase(
      WEB_WITH_HELD_MESSAGES,
      async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context, () => product.holdServerMessages());
        model.script(say('Here now.'));
        await expect(product.sendWhileInUse('Are you there?', 'Kimi Code Desktop')).rejects.toThrow('does not say the session is in use by another Kimi Code Desktop');
        await product.releaseServerMessages();
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        await terminal.waitIdle();
      },
    ),
    'fails when the window already turned read-only before the user could send': selfTestCase(
      { onlyOn: ['web'], reason: 'Without held server push frames, the window hides the composer as soon as the terminal takes the lock.' },
      async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        await product.expectSessionInUse('Kimi Code CLI');
        await expect(product.sendWhileInUse('Are you there?', 'Kimi Code CLI')).rejects.toThrow('needs a visible message input');
        model.hold('busy').release();
        await terminal.waitIdle();
      },
    ),
    'fails while a turn is running': {
      ...TERMINAL_AND_WEB,
      run: async ({ product, model }) => {
        model.script(held('mine', say('Finished first.'), 1));
        await product.send('Take your time.');
        await model.hold('mine').reached();
        await expect(product.sendWhileInUse('Are you there?', 'Kimi Code CLI')).rejects.toThrow('needs an idle product');
        model.hold('mine').release();
        await product.waitIdle();
        await product.expectReply('Finished first.');
      },
    },
  },
});
