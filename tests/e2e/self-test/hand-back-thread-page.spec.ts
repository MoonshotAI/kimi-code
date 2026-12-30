import { call, held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserTab, expect, openBrowserPage, selfTest } from '../support/scenario';

selfTest('handBackThreadPage', {
  positive: {
    'gives the page back, so that the thread goes on': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: async ({ product, model, site }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', ...openBrowserPage(`${site.origin}/save`), (request) => held('page', browse('page.text.snapshot', browserTab(request))), say('All nine routes answer.'));
        await product.send('Check the routes.');
        await model.hold('page').reached();
        await product.takeOverThreadPage('Check the routes');
        model.hold('page').release();
        await product.handBackThreadPage('Check the routes');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
      },
    },
  },
  negative: {
    'fails when the thread has the page': {
      browserSite: true,
      config: BROWSER_PERMISSION,
      run: async ({ product, model, site }) => {
        await product.startProject('Atlas Reader');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', ...openBrowserPage(`${site.origin}/save`), (request) => held('page', browse('page.text.snapshot', browserTab(request))), say('All nine routes answer.'));
        await product.send('Check the routes.');
        await model.hold('page').reached();
        await expect(product.handBackThreadPage('Check the routes')).rejects.toThrow('the user is not in control');
        model.hold('page').release();
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
      },
    },
  },
});
