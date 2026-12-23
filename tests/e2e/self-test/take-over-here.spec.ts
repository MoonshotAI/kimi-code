import { say } from '@moonshot-ai/testkit/model';

import { desktopTakenOver, expect, ON_DESKTOP, ON_WEB, type ScenarioContext, type SecondTerminal, selfTest, selfTestCase, webTakenOver } from '../support/scenario';

type Window = Pick<ScenarioContext<'web'>, 'model' | 'idleSessionsReleased'> & {
  readonly product: Pick<ScenarioContext<'web'>['product'], 'expectReply' | 'expectTakenOver' | 'submit' | 'takeOverHere' | 'waitIdle'>;
};

async function sendsTheDraft({ product, model, idleSessionsReleased }: Window, terminal: SecondTerminal): Promise<void> {
  await product.expectTakenOver('Kimi Code CLI', 'A draft.');
  model.hold('terminal').release();
  await terminal.waitIdle();
  await idleSessionsReleased();
  await product.takeOverHere();
  model.script(say('Here again.'));
  await product.submit('A draft.');
  await product.waitIdle();
  await product.expectReply('Here again.');
}

selfTest('takeOverHere', {
  positive: {
    'makes the Web window writable again, so the draft goes out': selfTestCase(ON_WEB, async (context) => {
      await sendsTheDraft(context, await webTakenOver(context));
    }),
    'makes the Desktop window writable again, so the draft goes out': selfTestCase(ON_DESKTOP, async (context) => {
      await sendsTheDraft(context, await desktopTakenOver(context));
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
