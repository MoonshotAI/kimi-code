import { call, held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserTab, expect, openBrowserPage, selfTest } from '../support/scenario';

selfTest('takeOverThreadPage', {
  positive: {
    'takes the page, so that the next step of the thread waits': {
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
    'fails when the user already has the page': {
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
        await expect(product.takeOverThreadPage('Check the routes')).rejects.toThrow('is not in control of its page');
        await product.handBackThreadPage('Check the routes');
        model.hold('page').release();
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
      },
    },
  },
});
