import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, openBrowserPage, selfTest, type ScenarioBody, type ScenarioContext } from '../support/scenario';

function whileTheAgentWaits(check: (context: ScenarioContext<'desktop'>) => Promise<void>, allowedError?: 'BROWSER_USER_TAKEOVER'): ScenarioBody<'desktop'> {
  return async (context) => {
    const { product, model, site } = context;
    model.script(
      ...openBrowserPage(`${site.origin}/desk`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Delete draft')),
      (request) => held('confirm-open', browse('tab.get_state', browserTab(request), allowedError)),
      say('The confirm is answered.'),
    );
    await product.send('Delete the draft on the desk page.');
    await model.hold('confirm-open').reached();
    await check(context);
    await product.answerPageDialog('Delete the draft?', 'Cancel');
    model.hold('confirm-open').release();
    await product.waitIdle();
    await product.expectReply('The confirm is answered.');
  };
}

selfTest('expectPageDialog', {
  positive: {
    'finds a dialog the agent waits on by its text and the agent mark': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: whileTheAgentWaits(async ({ product }) => {
        await product.expectPageDialog('Delete the draft?', 'agent');
      }),
    },
    'finds a dialog left to the user without the agent mark once the user takes over': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: whileTheAgentWaits(async ({ product }) => {
        await product.takeOverBrowser();
        await product.expectPageDialog('Delete the draft?', 'user');
      }, 'BROWSER_USER_TAKEOVER'),
    },
  },
  negative: {
    'fails when no dialog says the text': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: whileTheAgentWaits(async ({ product }) => {
        await expect(product.expectPageDialog('Rename the draft?', 'agent')).rejects.toMatchObject({
          message: expect.stringContaining('found no page dialog that says it'),
          dialogs: [{ text: expect.stringContaining('Delete the draft?'), agent: true }],
        });
      }),
    },
    'fails when the dialog still carries the agent mark': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: whileTheAgentWaits(async ({ product }) => {
        await expect(product.expectPageDialog('Delete the draft?', 'user')).rejects.toMatchObject({
          message: expect.stringContaining('found it still marked as answered by the agent'),
          dialogs: [{ text: expect.stringContaining('Delete the draft?'), agent: true }],
        });
      }),
    },
  },
});
