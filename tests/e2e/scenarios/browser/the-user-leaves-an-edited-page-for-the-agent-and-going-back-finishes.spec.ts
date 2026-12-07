import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browseUntil, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario, showsBrowserPage } from '../../support/scenario';

const LEAVE_WARNING = 'Changes you made may not be saved';

scenario(
  'lets the user choose Leave when the agent goes back from an edited page, and then the tab goes back',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    model.script(
      ...openBrowserPage(`${site.origin}/save`),
      browse('tab.navigate', (request) => ({ ...browserTab(request), url: `${site.origin}/editor` })),
      browse('tab.wait_for_load', (request) => ({ ...browserTab(request), state: 'complete' })),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.type_text', { ...browserElement(request, 'textbox', 'Draft'), text: 'Unsaved notes' }),
      browse('tab.go_back', browserTab),
      (request) => held('asked-to-leave', browse('tab.get_state', browserTab(request))),
      browseUntil(model, 'tab.get_state', showsBrowserPage('Save receipt'), say('You left the editor and the tab went back.')),
    );
    await product.send('Write a draft on the editor page, then go back.');
    const asked = await model.hold('asked-to-leave').reached();
    const refused = lastBrowserText(asked);
    expect(refused).toContain('operation: tab.go_back');
    expect(refused).toContain('ok: false');
    expect(refused).toMatch(/^ +dialog-[\w-]+,[\w-]+,beforeunload,.*,agent,/m);
    await product.expectPageDialog(LEAVE_WARNING, 'agent');
    await product.answerPageDialog(LEAVE_WARNING, 'Leave');

    model.hold('asked-to-leave').release();
    await product.waitIdle();
    const results = model.requests('main').map((request) => request.texts('tool').at(-1) ?? '');
    expect(results.filter((text) => /^ +record-[\w-]+,beforeunload,.*,left,user,/m.test(text))).toHaveLength(1);
    expect(showsBrowserPage('Save receipt')(results.at(-1)!)).toBe(true);
    await product.expectReply('You left the editor and the tab went back.');
  },
);
