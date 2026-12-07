import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserDialog, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario, showsBrowserPage } from '../../support/scenario';

scenario(
  'shows the user where the agent wants to go when an edited page refuses to leave, keeps the edits when the agent stays, and goes there only when the agent leaves',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    const next = `${site.origin}/next`;
    model.script(
      ...openBrowserPage(`${site.origin}/editor`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.type_text', { ...browserElement(request, 'textbox', 'Draft'), text: 'Unsaved notes' }),
      (request) => browse('tab.navigate', { ...browserTab(request), url: next }),
      (request) => held('asked-to-leave', browse('page.dialog.respond', { ...browserDialog(request, 'beforeunload'), accept: false })),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('tab.navigate', { ...browserTab(request), url: next }),
      (request) => browse('page.dialog.respond', { ...browserDialog(request, 'beforeunload'), accept: true }),
      browse('tab.wait_for_load', (request) => ({ ...browserTab(request), state: 'complete' })),
      say('You are on the next page now.'),
    );
    await product.send('Write a draft on the editor page, then try to go to the next page.');
    const refused = lastBrowserText(await model.hold('asked-to-leave').reached());
    expect(refused).toContain('operation: tab.navigate');
    expect(refused).toContain('ok: false');
    expect(refused).toMatch(/^ +dialog-[\w-]+,[\w-]+,beforeunload,.*,agent,/m);
    await product.expectPageDialog(`Next page: ${next}`, 'agent');

    model.hold('asked-to-leave').release();
    await product.waitIdle();
    const results = model.requests('main').map((request) => request.texts('tool').at(-1) ?? '');
    const answers = results.filter((text) => text.includes('operation: page.dialog.respond'));
    expect(answers).toHaveLength(2);
    expect(answers[0]).toMatch(/^ +record-[\w-]+,beforeunload,.*,stayed,agent,/m);
    expect(showsBrowserPage('Draft editor')(answers[0]!)).toBe(true);
    expect(answers[1]).toMatch(/^ +record-[\w-]+,beforeunload,.*,left,agent,/m);
    const kept = results.filter((text) => text.includes('operation: page.elements.snapshot')).at(-1)!;
    expect(kept).toMatch(/^ +e\d+,textbox,Draft,[^,]*,Unsaved notes,/m);
    expect(showsBrowserPage('Next page')(results.at(-1)!)).toBe(true);
    expect(site.shown).toEqual(['Draft editor', 'Next page']);
    await product.expectReply('You are on the next page now.');
  },
);
