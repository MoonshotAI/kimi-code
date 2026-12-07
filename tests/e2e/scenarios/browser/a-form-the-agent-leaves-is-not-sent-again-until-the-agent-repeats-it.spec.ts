import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browseUntil, browserDialog, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario, showsBrowserPage } from '../../support/scenario';

const REPEAT_FORM = 'This page was submitting a form. After you choose Leave, submit it again.';

scenario(
  'does not send a form again when the agent leaves the edited page that held it, and sends it once when the agent submits it again',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    model.script(
      ...openBrowserPage(`${site.origin}/form`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.type_text', { ...browserElement(request, 'textbox', 'Comment'), text: 'Looks good' }),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Send feedback')),
      browseUntil(
        model,
        'tab.get_state',
        (text) => /^ +dialog-[\w-]+,[\w-]+,beforeunload,/m.test(text),
        (request) => held('asked-to-leave', browse('page.dialog.respond', { ...browserDialog(request, 'beforeunload'), accept: true })),
        browse('page.elements.snapshot', browserTab),
        (request) => browse('page.element.click', browserElement(request, 'button', 'Send feedback')),
        browseUntil(model, 'tab.get_state', showsBrowserPage('Feedback sent'), say('Your feedback is sent.')),
      ),
    );
    await product.send('Send "Looks good" on the feedback form.');
    const asked = await model.hold('asked-to-leave').reached();
    expect(lastBrowserText(asked)).toMatch(/^ +dialog-[\w-]+,[\w-]+,beforeunload,.*,agent,/m);
    await product.expectPageDialog(REPEAT_FORM, 'agent');
    expect(site.feedback).toBe(0);

    model.hold('asked-to-leave').release();
    await product.waitIdle();
    const results = model.requests('main').map((request) => request.texts('tool').at(-1) ?? '');
    const left = results.find((text) => text.includes('operation: page.dialog.respond'))!;
    expect(left).toMatch(/^ +record-[\w-]+,beforeunload,.*,accepted,agent,/m);
    expect(left).toContain('Leaving the page is allowed now; repeat the action that navigates away.');
    expect(showsBrowserPage('Feedback form')(left)).toBe(true);
    const kept = results.filter((text) => text.includes('operation: page.elements.snapshot')).at(-1)!;
    expect(kept).toMatch(/^ +e\d+,textbox,Comment,[^,]*,Looks good,/m);
    expect(showsBrowserPage('Feedback sent')(results.at(-1)!)).toBe(true);
    expect(site.feedback).toBe(1);
    await product.expectReply('Your feedback is sent.');
  },
);
