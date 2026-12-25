import { bash, batch, call, edit, say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const COMMIT = "git -c user.name=Thread -c user.email=thread@example.com commit -qam 'Rename the title'";

function titleThread(told: string): string {
  const id = /thread-rename-the-title-[0-9a-z]+/.exec(told)?.[0];
  if (id === undefined) throw new Error('The coordinator was not told the id of the thread.');
  return id;
}

scenario(
  'each thread works in its own worktree, its changes are shown there, and nothing uncommitted goes without asking before the merge',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.', git: {}, workspace: { 'README.md': '# Atlas\nThe reader.\n' } },
  async ({ product, model, workspace }) => {
    await product.startProject('Atlas Reader');
    model.script(
      batch(
        call('ThreadCreate', { title: 'Rename the title', brief: 'Give the readme a better title.', worktree: true }),
        call('ThreadCreate', { title: 'Draft the notes', brief: 'Draft the release notes.', worktree: true }),
      ),
      say('Each works in its own worktree.'),
    );
    model.lane('main').unscripted({ reply: say('Noted.') });
    const title = model.scriptFor(
      'Give the readme a better title.',
      edit({ path: 'README.md', old_string: '# Atlas\n', new_string: '# Atlas Reader\n' }),
      say('The title is new.'),
      bash({ command: COMMIT, description: 'Commit the title' }),
      say('Committed on my branch.'),
    );
    model.scriptFor('Draft the release notes.', write({ path: 'draft.md', content: 'First draft.\n' }), say('The draft is there.'));

    await product.send('Rename the title and draft the notes.');
    await product.expectProjectLine('The title is new.');
    await product.expectProjectLine('The draft is there.');
    await product.expectThreads([
      { title: 'Rename the title', status: 'idle' },
      { title: 'Draft the notes', status: 'idle' },
    ]);
    await workspace.expectFile('README.md', '# Atlas\nThe reader.\n');
    await workspace.expectMissing('draft.md');
    expect(await workspace.worktrees(), '每个子会话一个工作树').toHaveLength(2);

    await product.openThread('Rename the title');
    await product.expectGitChanges({ 'README.md': { status: 'modified', added: ['# Atlas Reader'], removed: ['# Atlas'] } });
    await product.expectProjectWorktrees([
      { title: 'Rename the title', status: 'In use' },
      { title: 'Draft the notes', status: 'In use' },
    ]);
    await product.expectManagedWorktrees('Atlas Reader', ['Rename the title', 'Draft the notes']);

    await product.sendInThread('Rename the title', 'Commit it.', 'Committed on my branch.');
    expect(title.requests().at(-1)?.texts('tool').at(-1), '子会话在自己的工作树里提交成功').not.toContain('fatal');
    await product.expectProjectLine('Committed on my branch.');
    await product.waitIdle();
    await product.markThreadDone('Rename the title');
    await product.markThreadDone('Draft the notes');
    await product.deleteThread('Draft the notes', ['draft.md'], 'cancel');
    await product.removeProjectWorktree('Draft the notes', ['draft.md'], 'cancel');
    const kept = await Promise.all((await workspace.worktrees()).map((checkout) => checkout.read('draft.md').catch(() => '')));
    expect(kept, '取消之后草稿还在工作树里').toContain('First draft.\n');

    await workspace.expectFile('README.md', '# Atlas\nThe reader.\n');
    model.script(call('WrapUp', { recap: 'It is finished.', ask: 'What should happen with it?', options: ['Add to main on this computer', 'Leave it on its own branch'] }), say('The title is finished.'));
    await product.send('What is finished?');
    await product.waitIdle();
    await workspace.expectFile('README.md', '# Atlas\nThe reader.\n');
    model.script((request) => call('MergeThreads', { thread_ids: [titleThread(request.rawBody)] }), say('The title is in main now.'));
    await product.mergeThreads(['Rename the title']);
    await workspace.expectFile('README.md', '# Atlas Reader\nThe reader.\n');
    await workspace.expectMissing('draft.md');
    await product.removeProjectWorktree('Draft the notes', ['draft.md'], 'remove');
    await product.waitIdle();
  },
);
