import { call, say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FIRST = 'echo first > setup-ran.txt';
const SECOND = 'echo second > setup-ran.txt';

function setupScriptPath(told: string): string {
  const folder = /auto-approved\): (.+?)\/memory /.exec(told)?.[1];
  if (folder === undefined) throw new Error('The thread was not told where the project keeps its files.');
  return `${folder}/setup.sh`;
}

scenario(
  'a setup script runs in every new worktree, and a version changed by a thread runs only after the user approves it',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.', git: {}, workspace: { 'README.md': '# Atlas\n' } },
  async ({ product, model, workspace }) => {
    await product.startProject('Atlas Reader');
    await product.writeSetupScript(FIRST);
    model.lane('main').unscripted({ reply: say('Noted.') });
    const markers = async (): Promise<string[]> => (await Promise.all((await workspace.worktrees()).map((checkout) => checkout.read('setup-ran.txt')))).map((text) => text.trim()).toSorted();

    model.script(call('ThreadCreate', { title: 'Speed up setup', brief: 'Make the setup faster.', worktree: true }), say('One thread is on it.'));
    model.scriptFor('Make the setup faster.', (request) => write({ path: setupScriptPath(request.texts('user').join('\n')), content: SECOND }), say('The script is faster.'));
    await product.send('The setup is slow, speed it up.');
    await product.expectProjectLine('The script is faster.');
    await product.waitIdle();
    expect(await markers(), '批准过的脚本在新工作树里跑过').toEqual(['first']);

    await product.expectSetupScript('Changed by Speed up setup');
    model.script(call('ThreadCreate', { title: 'Check the routes', brief: 'Check every route.', worktree: true }), say('Another one started.'));
    model.scriptFor('Check every route.', say('All nine routes answer.'));
    await product.send('Check the routes.');
    await product.expectProjectLine('All nine routes answer.');
    await product.waitIdle();
    expect(await markers(), '没批准的版本不会执行，旧版本照样跑').toEqual(['first', 'first']);

    await product.reviewSetupScript({ changedBy: 'Speed up setup', removed: [FIRST], added: [SECOND] }, 'use');
    await product.expectSetupScript('Approved');
    model.script(call('ThreadCreate', { title: 'Write the report', brief: 'Write the whole report.', worktree: true }), say('The last one started.'));
    model.scriptFor('Write the whole report.', say('The report is ready.'));
    await product.send('Write a report.');
    await product.expectProjectLine('The report is ready.');
    await product.waitIdle();
    expect(await markers(), '批准之后才执行新版本').toEqual(['first', 'first', 'second']);
  },
);
