import { held, say, type FakeModel } from '@moonshot-ai/testkit/model';

import { expect, occupyImportedSession, selfTest, selfTestCase, type SecondTerminal } from '../support/scenario';

const TERMINAL_AND_WEB = {
  onlyOn: ['tui', 'web'],
  reason: 'kimi acp has no "Session in use" prompt; Desktop hides sessions kimi in a terminal creates until the user imports them.',
} as const;

async function busyTerminal(model: FakeModel, open: () => Promise<SecondTerminal>): Promise<SecondTerminal> {
  model.script(say('Ready.'), held('busy', say('Done over there.')));
  const terminal = await open();
  await terminal.send('Get ready.');
  await terminal.waitIdle();
  await terminal.expectReply('Ready.');
  await terminal.send('Keep working.');
  await model.hold('busy').reached();
  return terminal;
}

selfTest('sendWhileInUse', {
  positive: {
    'follows the imported session while Desktop waits for the CLI': selfTestCase(
      { onlyOn: ['desktop'], reason: 'Desktop explicitly imports a terminal conversation before the CLI reopens it.' },
      async context => {
        const { product, model } = context;
        const terminal = await occupyImportedSession(context, 'Inspect the route.', 'Check the roads.', 'Route checked.', 'Continue now.');
        await product.sendWhileInUse('Can we continue?', 'Kimi Code CLI');
        await product.cancelBusySend();
        await product.expectComposer('Can we continue?');
        expect(model.requests('main')).toHaveLength(3);
        model.hold('route').release();
        await terminal.waitIdle();
        await terminal.exit();
        await product.submit('Can we continue?');
        await product.waitIdle();
        await product.expectReply('Continue now.');
      },
    ),
    'sees the product say kimi in another terminal is using the session, and sends nothing': {
      ...TERMINAL_AND_WEB,
      run: async ({ product, model, secondTerminal }) => {
        const terminal = await busyTerminal(model, secondTerminal);
        await product.restart();
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        expect(model.requests('main')).toHaveLength(2);
        model.hold('busy').release();
        await terminal.waitIdle();
        await terminal.exit();
        model.script(say('Here now.'));
        await product.retrySend();
        await product.waitIdle();
        await product.expectReply('Here now.');
      },
    },
  },
  negative: {
    'does not mistake a normal Desktop reply for an occupied session': selfTestCase(
      { onlyOn: ['desktop'], reason: 'The other clients have their own negative cases.' },
      async ({ product, model }) => {
        model.script(say('Only me.'));
        await expect(product.sendWhileInUse('Anybody there?', 'Kimi Code CLI')).rejects.toThrow('the session is in use by another Kimi Code CLI');
        await product.waitIdle();
        await product.expectReply('Only me.');
      },
    ),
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
    'fails when the prompt names another client than the one using the session': {
      ...TERMINAL_AND_WEB,
      run: async ({ product, model, secondTerminal }) => {
        const terminal = await busyTerminal(model, secondTerminal);
        await product.restart();
        await expect(product.sendWhileInUse('Are you there?', 'Kimi Code Desktop')).rejects.toThrow('does not say the session is in use by another Kimi Code Desktop');
        model.hold('busy').release();
        await terminal.waitIdle();
        await terminal.exit();
        model.script(say('Here now.'));
        await product.retrySend();
        await product.waitIdle();
        await product.expectReply('Here now.');
      },
    },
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
