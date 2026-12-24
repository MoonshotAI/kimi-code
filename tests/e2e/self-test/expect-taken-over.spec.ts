import { desktopTakenOver, expect, ON_DESKTOP, ON_WEB, type ScenarioContext, type SecondTerminal, selfTest, selfTestCase, webTakenOver } from '../support/scenario';

type Window = { readonly product: Pick<ScenarioContext<'web'>['product'], 'expectComposer' | 'expectTakenOver'>; readonly model: ScenarioContext<'web'>['model'] };

async function terminalFinishes({ model }: Window, terminal: SecondTerminal): Promise<void> {
  model.hold('terminal').release();
  await terminal.waitIdle();
}

async function keepsTheDraft(context: Window, terminal: SecondTerminal): Promise<void> {
  await context.product.expectTakenOver('Kimi Code CLI', 'A draft.');
  await context.product.expectComposer('A draft.');
  await terminalFinishes(context, terminal);
}

async function namesAnotherClient(context: Window, terminal: SecondTerminal): Promise<void> {
  await expect(context.product.expectTakenOver('Kimi Code Desktop', 'A draft.')).rejects.toThrow('expected the window to name Kimi Code Desktop');
  await context.product.expectComposer('');
  await terminalFinishes(context, terminal);
}

selfTest('expectTakenOver', {
  positive: {
    'sees the read-only Web window name the terminal, and keep the draft when the user presses Enter': selfTestCase(ON_WEB, async (context) => {
      await keepsTheDraft(context, await webTakenOver(context));
    }),
    'sees the read-only Desktop window name the terminal, and keep the draft when the user presses Enter': selfTestCase(ON_DESKTOP, async (context) => {
      await keepsTheDraft(context, await desktopTakenOver(context));
    }),
  },
  negative: {
    'fails when the Web window names another client': selfTestCase(ON_WEB, async (context) => {
      await namesAnotherClient(context, await webTakenOver(context));
    }),
    'fails while the window can still write': {
      run: async ({ product }) => {
        await expect(product.expectTakenOver('Kimi Code CLI', 'A draft.')).rejects.toThrow('the window to say Kimi Code CLI took the session over');
        await product.expectComposer('');
      },
    },
  },
});
