import { call, say, write } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

function setupScriptPath(told: string): string {
  const folder = /auto-approved\): (.+?)\/memory /.exec(told)?.[1];
  if (folder === undefined) throw new Error('The thread was not told where the project keeps its files.');
  return `${folder}/setup.sh`;
}

selfTest('reviewSetupScript', {
  positive: {
    'reads the change of a thread and approves it': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        await product.writeSetupScript('echo first');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', (request) => write({ path: setupScriptPath(request.texts('user').join('\n')), content: 'echo second' }), say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await product.reviewSetupScript({ changedBy: 'Check the routes', removed: ['echo first'], added: ['echo second'] }, 'use');
        await product.expectSetupScript('Approved');
      },
    },
  },
  negative: {
    'closes the review when it shows another change, and leaves the script waiting': {
      git: {},
      workspace: { 'README.md': '# Atlas\n' },
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        await product.writeSetupScript('echo first');
        model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.' }), say('It is on it.'));
        model.lane('main').unscripted({ reply: say('Noted.') });
        model.scriptFor('Check every route.', (request) => write({ path: setupScriptPath(request.texts('user').join('\n')), content: 'echo second' }), say('All nine routes answer.'));
        await product.send('Check the routes.');
        await product.expectProjectLine('From Check the routes All nine routes answer.');
        await product.waitIdle();
        await expect(product.reviewSetupScript({ changedBy: 'Check the routes', removed: ['echo first'], added: ['echo third'] }, 'use')).rejects.toThrow('but the review says');
        await product.expectSetupScript('Changed by Check the routes');
      },
    },
  },
});
