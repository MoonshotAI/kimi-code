import { desktopSessionInUse, expect, ON_DESKTOP, ON_WEB, type ScenarioContext, type SecondTerminal, selfTest, selfTestCase, webSessionInUse } from '../support/scenario';

type Window = { readonly product: Pick<ScenarioContext<'web'>['product'], 'expectComposer' | 'expectSessionInUse'>; readonly model: ScenarioContext<'web'>['model'] };

async function releaseTerminal({ model }: Window, terminal: SecondTerminal): Promise<void> {
  model.hold('in-use').release();
  await terminal.waitIdle();
}

async function seesTheHolderOnOpen(context: Window, terminal: SecondTerminal): Promise<void> {
  await context.product.expectSessionInUse('Kimi Code CLI');
  await releaseTerminal(context, terminal);
}

async function namesAnotherClient(context: Window, terminal: SecondTerminal): Promise<void> {
  await expect(context.product.expectSessionInUse('Kimi Code Desktop')).rejects.toThrow('expected the window to say "In use by Kimi Code Desktop (PID "');
  await releaseTerminal(context, terminal);
}

selfTest('expectSessionInUse', {
  positive: {
    'opening an occupied session in Web names the holder and hides the message input': selfTestCase(ON_WEB, async (context) => {
      await seesTheHolderOnOpen(context, await webSessionInUse(context));
    }),
    'opening an occupied session in Desktop names the holder and hides the message input': selfTestCase(ON_DESKTOP, async (context) => {
      await seesTheHolderOnOpen(context, await desktopSessionInUse(context));
    }),
  },
  negative: {
    'fails when the banner names another client': selfTestCase(ON_WEB, async (context) => {
      await namesAnotherClient(context, await webSessionInUse(context));
    }),
    'fails when nobody else holds the session': {
      run: async ({ product }) => {
        await expect(product.expectSessionInUse('Kimi Code CLI')).rejects.toThrow('the window to say Kimi Code CLI is using the session');
        await product.expectComposer('');
      },
    },
  },
});
