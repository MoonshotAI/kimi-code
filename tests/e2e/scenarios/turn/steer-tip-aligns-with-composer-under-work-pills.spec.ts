import { bash, held, say, type ReplyStep } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'aligns the running steer tip with the message input and keeps even gaps below the work pills',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web render the composer steer tip below the background task work pills; TUI and ACP have no such tip.',
  },
  async ({ product, model, workspace }) => {
    const watcher = "printf 'wat%s\\n' ching; while [ ! -f bg-gate.txt ]; do sleep 0.1; done; printf 'log%s\\n' done";
    const build = "printf 'rea%s\\n' dy; while [ ! -f fg-gate.txt ]; do sleep 0.1; done; printf 'buil%s\\n' t";
    const steered = 'Use the release profile.';
    const answer = (): ReplyStep => held('answered', say('Built with the release profile.'));
    model.script(
      bash({ command: watcher, description: 'Watch build logs', run_in_background: true }),
      bash({ command: build, description: 'Run the slow build' }),
      (request) => {
        if (request.userTextsSinceReply.includes(steered)) return answer();
        model.script(answer());
        return say('Finished the build first.');
      },
    );

    await product.send('Run the slow build and watch the logs.');
    await product.approve();
    await product.approve();
    await product.expectTool({ name: 'Bash', target: build, status: 'running', output: 'ready' });
    await product.expectComposerLayout();
    await product.steer(steered);
    await product.expectComposerLayout();

    await workspace.write('fg-gate.txt', '');
    const answered = await model.hold('answered').reached();
    expect(answered.userTextsSinceReply.at(-1)).toBe(steered);
    expect(answered.texts('tool').join('\n')).toMatch(/(^|\n)built(\n|$)/);
    model.hold('answered').release();
    await product.waitIdle();
    await product.expectReply('Built with the release profile.');

    model.script(held('watcher-done', say('Build logs finished.')));
    await workspace.write('bg-gate.txt', '');
    const logs = await model.hold('watcher-done').reached();
    model.hold('watcher-done').release();
    await product.waitIdle();
    await product.expectReply('Build logs finished.');
    await product.expectTask({ description: 'Watch build logs', status: 'done', output: 'logdone' });
    expect(logs.texts('user').join('\n')).toContain('Watch build logs completed.');
  },
);
