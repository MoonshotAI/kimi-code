import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, openBrowserPage, selfTest, type ScenarioBody, type ScenarioContext } from '../support/scenario';

function whileTheAgentWaits(answer: (context: ScenarioContext<'desktop'>) => Promise<void>, decision: string): ScenarioBody<'desktop'> {
  return async (context) => {
    const { product, model, site } = context;
    model.script(
      ...openBrowserPage(`${site.origin}/desk`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Delete draft')),
      (request) => held('confirm-open', browse('tab.get_state', browserTab(request))),
      say('The confirm is answered.'),
    );
    await product.send('Delete the draft on the desk page.');
    await model.hold('confirm-open').reached();
    await answer(context);
    await expect.poll(() => site.decisions).toEqual([decision]);
    model.hold('confirm-open').release();
    await product.waitIdle();
    await product.expectReply('The confirm is answered.');
  };
}

selfTest('answerPageDialog', {
  positive: {
    'presses OK and waits for the dialog to close': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: whileTheAgentWaits(async ({ product }) => {
        await product.answerPageDialog('Delete the draft?', 'OK');
        await expect(product.answerPageDialog('Delete the draft?', 'OK')).rejects.toMatchObject({
          message: expect.stringContaining('found no page dialog that says it'),
          dialogs: [],
        });
      }, 'Draft deleted'),
    },
    'presses Cancel and waits for the dialog to close': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: whileTheAgentWaits(async ({ product }) => {
        await product.answerPageDialog('Delete the draft?', 'Cancel');
      }, 'Draft kept'),
    },
  },
  negative: {
    'fails without pressing anything when the dialog offers no such button': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: whileTheAgentWaits(async ({ product, site }) => {
        await expect(product.answerPageDialog('Delete the draft?', 'Leave')).rejects.toThrow('nothing was pressed');
        expect(site.decisions).toEqual([]);
        await product.answerPageDialog('Delete the draft?', 'Cancel');
      }, 'Draft kept'),
    },
    'fails when no dialog says the text': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: whileTheAgentWaits(async ({ product, site }) => {
        await expect(product.answerPageDialog('Rename the draft?', 'OK')).rejects.toMatchObject({
          message: expect.stringContaining('found no page dialog that says it'),
          dialogs: [{ text: expect.stringContaining('Delete the draft?'), agent: true }],
        });
        expect(site.decisions).toEqual([]);
        await product.answerPageDialog('Delete the draft?', 'OK');
      }, 'Draft deleted'),
    },
  },
});
