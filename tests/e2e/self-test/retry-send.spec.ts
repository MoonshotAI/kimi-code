import { held, say, type FakeModel } from '@moonshot-ai/testkit/model';

import { expect, selfTest, type SecondTerminal } from '../support/scenario';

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

selfTest('retrySend', {
  positive: {
    'sends the message once the other terminal has exited, with what it wrote meanwhile': {
      ...TERMINAL_AND_WEB,
      run: async ({ product, model, secondTerminal }) => {
        const terminal = await busyTerminal(model, secondTerminal);
        await product.restart();
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        model.hold('busy').release();
        await terminal.waitIdle();
        await terminal.exit();
        model.script(say('Here now.'));
        await product.retrySend();
        await product.waitIdle();
        await product.expectReply('Here now.');
        await product.expectTranscript('Done over there.');
        expect(model.requests('main')[2]?.userTextsSinceReply).toEqual(['Are you there?']);
      },
    },
  },
  negative: {
    'fails without a "Session in use" prompt to answer': {
      ...TERMINAL_AND_WEB,
      run: async ({ product }) => {
        await expect(product.retrySend()).rejects.toThrow('call sendWhileInUse() first');
        await product.expectComposer('');
      },
    },
  },
});
