import { bash, call, say, write } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'a read-only thread can look around, but neither Write nor Bash lets it change a file',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.', workspace: { 'README.md': '# Atlas\n' } },
  async ({ product, model, workspace }) => {
    await product.startProject('Atlas Reader');
    model.script(call('ThreadCreate', { title: 'Review the readme', brief: 'Review the whole readme.', read_only: true }), say('The review started.'));
    model.lane('main').unscripted({ reply: say('Noted.') });
    const review = model.scriptFor(
      'Review the whole readme.',
      write({ path: 'review.md', content: 'Looks fine.\n' }),
      bash({ command: 'echo fine > review.md', description: 'Write the review' }),
      bash({ command: 'cat README.md', description: 'Read the readme' }),
      say('I could read it, and changed nothing.'),
    );
    await product.send('Have someone review the readme.');
    await product.expectProjectLine('I could read it, and changed nothing.');
    await product.expectThreads([{ title: 'Review the readme', status: 'idle' }]);
    const results = review.requests().at(-1)?.texts('tool') ?? [];
    expect(results, '三次调用各有一个结果').toHaveLength(3);
    expect(results[0], 'Write 被拒绝').toContain('read-only');
    expect(results[1], '会改文件的命令被拒绝').toContain('read-only');
    expect(results[2], '只读命令照常执行').toContain('# Atlas');
    await workspace.expectMissing('review.md');
    await workspace.expectFile('README.md', '# Atlas\n');
    await product.waitIdle();
  },
);
