import { batch, call, held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserTab, expect, lastBrowserText, openBrowserPage, scenario } from '../../support/scenario';

scenario(
  'two threads drive a page each, the user takes over one while the other goes on, and hands it back',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that threads can drive.', browserSite: true, config: BROWSER_PERMISSION },
  async ({ product, model, site }) => {
    await product.startProject('Atlas Reader');
    model.script(
      batch(
        call('ThreadCreate', { title: 'Read the receipt', brief: 'Read the receipt page.' }),
        call('ThreadCreate', { title: 'Watch the form', brief: 'Watch the form page.' }),
      ),
      say('Each has a page.'),
    );
    model.lane('main').unscripted({ reply: say('Noted.') });
    const receipt = model.scriptFor(
      'Read the receipt page.',
      ...openBrowserPage(`${site.origin}/save`),
      (request) => held('receipt', browse('page.text.snapshot', browserTab(request))),
      say('The receipt is read.'),
    );
    const form = model.scriptFor(
      'Watch the form page.',
      ...openBrowserPage(`${site.origin}/save?form`),
      (request) => held('form', browse('page.text.snapshot', browserTab(request))),
      say('The form is fine.'),
    );
    await product.send('Read the receipt and watch the form.');
    await model.hold('receipt').reached();
    await model.hold('form').reached();
    await product.takeOverThreadPage('Read the receipt');
    const waiting = receipt.requests().length;
    model.hold('receipt').release();
    model.hold('form').release();
    await product.expectProjectLine('The form is fine.');
    await product.expectThreads([
      { title: 'Read the receipt', status: 'working' },
      { title: 'Watch the form', status: 'idle' },
    ]);
    expect(receipt.requests().length, '页面在用户手里时，子会话的下一步一直等着').toBe(waiting);
    expect(lastBrowserText(form.requests().at(-1)!), '另一个子会话照常读到自己的页面').toContain('Save sends the receipt to the server.');

    await product.handBackThreadPage('Read the receipt');
    await product.expectProjectLine('The receipt is read.');
    expect(lastBrowserText(receipt.requests().at(-1)!), '交还之后读取继续完成').toContain('Save sends the receipt to the server.');
    await product.waitIdle();
  },
);
