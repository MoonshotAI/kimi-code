import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario } from '../../support/scenario';

scenario(
  'shows the user a location request the page made under agent control, makes the agent wait for the user, and gives the page the user’s Block',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    const prompt = `Allow ${site.origin} to use Location?`;
    model.script(
      ...openBrowserPage(`${site.origin}/places`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Share location')),
      (request) => held('location-asked', browse('page.elements.snapshot', browserTab(request))),
      (request) => browse('page.element.hover', browserElement(request, 'button', 'Share screen')),
      (request) => held('waiting-for-user', browse('page.elements.snapshot', browserTab(request))),
      say('You blocked the location request, so I cannot find the nearest store.'),
    );
    await product.send('Find the nearest store on the store finder page.');
    await model.hold('location-asked').reached();
    await product.expectPageDialog(prompt, 'user');
    model.hold('location-asked').release();

    const waiting = lastBrowserText(await model.hold('waiting-for-user').reached());
    expect(waiting).toContain('operation: page.element.hover');
    expect(waiting).toContain('WAITING_FOR_USER');
    expect(waiting).toContain('site permission prompt (location)');
    expect(site.decisions).toEqual([]);
    await product.answerPageDialog(prompt, 'Block');
    await expect.poll(() => site.decisions).toEqual(['Location error 1']);
    model.hold('waiting-for-user').release();
    await product.waitIdle();
    expect(lastBrowserText(model.requests('main').at(-1)!)).toMatch(/^ok: true\r?$/m);
    await product.expectReply('You blocked the location request, so I cannot find the nearest store.');
  },
);
