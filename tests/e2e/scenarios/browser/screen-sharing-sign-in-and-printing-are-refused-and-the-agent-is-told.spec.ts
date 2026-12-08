import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, openBrowserPage, scenario } from '../../support/scenario';

const PRINTING = 'The page tried to open the print dialog. Printing is blocked while the browser tool controls the tab; ask the user to print if needed.';
const SCREEN_SHARING = 'The page asked to capture the screen or a window. Screen sharing is not supported in the built-in browser, so the request was denied.';

scenario(
  'refuses printing, screen sharing and an HTTP sign-in the page asks for under agent control, tells the agent once each, and lets the page go on',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    const signIn = `${site.origin} asked for a username and password (HTTP authentication). HTTP authentication is not supported in the built-in browser, so the request was cancelled`;
    model.script(
      ...openBrowserPage(`${site.origin}/places`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Print the list')),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'button', 'Share screen')),
      (request) => held('screen-asked', browse('tab.navigate', { ...browserTab(request), url: `${site.origin}/members` })),
      (request) => held('members-opened', browse('tab.get_state', browserTab(request))),
      say('The page wanted printing, screen sharing and a sign-in; none of them work here.'),
    );
    await product.send('Print the store list, share it on screen, then open the members page.');
    await model.hold('screen-asked').reached();
    await expect.poll(() => site.decisions).toEqual(['Print returned', 'Screen sharing failed: NotAllowedError']);
    model.hold('screen-asked').release();
    await model.hold('members-opened').reached();
    await expect.poll(() => site.shown).toEqual(['Store finder', 'Members only']);
    model.hold('members-opened').release();
    await product.waitIdle();
    const results = model.requests('main').map((request) => request.texts('tool').at(-1) ?? '');
    expect(results.filter((text) => text.includes(PRINTING))).toHaveLength(1);
    expect(results.filter((text) => text.includes(SCREEN_SHARING))).toHaveLength(1);
    expect(results.filter((text) => text.includes(signIn))).toHaveLength(1);
    await product.expectReply('The page wanted printing, screen sharing and a sign-in; none of them work here.');
  },
);
