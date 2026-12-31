import { desktopTakenOver, expect, ON_DESKTOP, ON_WEB, type ScenarioContext, type SecondTerminal, selfTest, selfTestCase, webTakenOver } from '../support/scenario';

type Window = { readonly product: Pick<ScenarioContext<'web'>['product'], 'expectComposer' | 'expectTakenOver'>; readonly model: ScenarioContext<'web'>['model'] };

async function terminalFinishes({ model }: Window, terminal: SecondTerminal): Promise<void> {
  model.hold('terminal').release();
  await terminal.waitIdle();
}

async function hidesTheComposer(context: Window, terminal: SecondTerminal): Promise<void> {
  await context.product.expectTakenOver('Kimi Code CLI');
  expect(context.model.requests('main'), '窗口被接管转为只读后没有发出额外请求').toHaveLength(4);
  await terminalFinishes(context, terminal);
}

async function namesAnotherClient(context: Window, terminal: SecondTerminal): Promise<void> {
  await expect(context.product.expectTakenOver('Kimi Code Desktop')).rejects.toThrow('expected the window to say "Taken over by Kimi Code Desktop (PID "');
  await terminalFinishes(context, terminal);
}

selfTest('expectTakenOver', {
  positive: {
    'sees the read-only Web window name the terminal and hide the message input': selfTestCase(ON_WEB, async (context) => {
      await hidesTheComposer(context, await webTakenOver(context));
    }),
    'sees the read-only Desktop window name the terminal and hide the message input': selfTestCase(ON_DESKTOP, async (context) => {
      await hidesTheComposer(context, await desktopTakenOver(context));
    }),
  },
  negative: {
    'fails when the Web window names another client': selfTestCase(ON_WEB, async (context) => {
      await namesAnotherClient(context, await webTakenOver(context));
    }),
    'fails while the window can still write': {
      run: async ({ product }) => {
        await expect(product.expectTakenOver('Kimi Code CLI')).rejects.toThrow('the window to say Kimi Code CLI took the session over');
        await product.expectComposer('');
      },
    },
  },
});
