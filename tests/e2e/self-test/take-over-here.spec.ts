import { say } from '@moonshot-ai/testkit/model';

import { busyTerminal, desktopTakenOver, expect, ON_DESKTOP, ON_WEB, type ScenarioContext, type SecondTerminal, selfTest, selfTestCase, WEB_WITH_HELD_MESSAGES, webTakenOver } from '../support/scenario';

type Window = Pick<ScenarioContext<'web'>, 'model'> & {
  readonly product: Pick<ScenarioContext<'web'>['product'], 'expectReply' | 'expectTakenOver' | 'send' | 'takeOverHere' | 'waitIdle'>;
};

async function restoresTheComposer({ product, model }: Window, terminal: SecondTerminal): Promise<void> {
  await product.expectTakenOver('Kimi Code CLI');
  model.hold('terminal').release();
  await terminal.waitIdle();
  await product.takeOverHere();
  model.script(say('Here again.'));
  await product.send('A draft.');
  await product.waitIdle();
  await product.expectReply('Here again.');
}

selfTest('takeOverHere', {
  positive: {
    'makes the Web window writable again and shows the message input without asking': selfTestCase(ON_WEB, async (context) => {
      await restoresTheComposer(context, await webTakenOver(context));
    }),
    'makes the Desktop window writable again and shows the message input without asking': selfTestCase(ON_DESKTOP, async (context) => {
      await restoresTheComposer(context, await desktopTakenOver(context));
    }),
    'resends a rolled-back Web send once when the user clicks the in-use banner': selfTestCase(WEB_WITH_HELD_MESSAGES, async (context) => {
      const { product, model } = context;
      const terminal = await busyTerminal(context, () => product.holdServerMessages());
      model.script(say('Here now.'));
      await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
      await product.releaseServerMessages();
      await product.takeOverHere();
      await product.waitIdle();
      await product.expectReply('Here now.');
      await terminal.waitIdle();
      expect(model.requests('main'), '点横幅接管后待发消息自动续发恰好一次').toHaveLength(3);
      expect(model.requests('main').at(-1)?.userTextsSinceReply, '模型收到对方未答完的提问和续发消息').toEqual(['Keep working.', 'Are you there?']);
    }),
  },
  negative: {
    'fails in a window nobody took over': {
      run: async ({ product }) => {
        await expect(product.takeOverHere()).rejects.toThrow('needs a window that another client made read-only');
        await product.expectComposer('');
      },
    },
  },
});
