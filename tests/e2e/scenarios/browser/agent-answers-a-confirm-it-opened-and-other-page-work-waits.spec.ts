import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserDialog, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario } from '../../support/scenario';

scenario(
  'shows the user a confirm the agent opened, refuses other page work until the agent answers it, and the page gets the answer',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    model.script(
      ...openBrowserPage(`${site.origin}/desk`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Delete draft')),
      (request) => held('dialog-open', browse('page.text.snapshot', browserTab(request))),
      (request) => browse('page.dialog.respond', { ...browserDialog(request, 'confirm'), accept: true }),
      say('The draft is deleted.'),
    );
    await product.send('Delete the draft on the desk page.');
    const clicked = await model.hold('dialog-open').reached();
    const opened = lastBrowserText(clicked);
    expect(opened).toContain('operation: page.element.click');
    expect(opened).toMatch(/^ +dialog-[\w-]+,[\w-]+,confirm,"[^"]+",Delete the draft\?,agent,/m);
    await product.expectPageDialog('Delete the draft?', 'agent');
    expect(site.decisions).toEqual([]);

    model.hold('dialog-open').release();
    await product.waitIdle();
    const requests = model.requests('main');
    const refused = lastBrowserText(requests.at(-2)!);
    expect(refused).toContain('operation: page.text.snapshot');
    expect(refused).toContain('ok: false');
    expect(refused).toContain('DIALOG_OPEN');
    const answered = lastBrowserText(requests.at(-1)!);
    expect(answered).toContain('operation: page.dialog.respond');
    expect(answered).toContain('ok: true');
    expect(answered).toContain('outcome: accepted');
    expect(site.decisions).toEqual(['Draft deleted']);
    await product.expectReply('The draft is deleted.');
  },
);
