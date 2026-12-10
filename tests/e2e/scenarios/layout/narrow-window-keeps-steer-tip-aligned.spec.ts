import { bash, held, say, type ReplyStep } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the wrapped running steer tip aligned with the message input in a narrow window',
  {
    onlyOn: ['web'],
    reason: 'Only the Web interface can be narrowed by a user operation the tests can perform; TUI and ACP have no steer tip, and Desktop needs code in Electron to resize.',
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

    await product.resize('narrow');
    await product.send('Run the slow build and watch the logs.');
    await product.approve();
    await product.approve();
    await product.expectTool({ name: 'Bash', target: build, status: 'running', output: 'ready' });
    await product.expectComposerLayout();
    await product.steer(steered);
    await product.expectComposerLayout();

    await workspace.write('fg-gate.txt', '');
    const answered = await model.hold('answered').reached();
    expect(answered.userTextsSinceReply.at(-1), '窄窗口里用户插话原样交给模型').toBe(steered);
    expect(answered.texts('tool').join('\n'), '插话后的请求仍带着构建命令的输出').toMatch(/(^|\n)built(\n|$)/);
    model.hold('answered').release();
    await product.waitIdle();
    await product.expectReply('Built with the release profile.');

    model.script(held('watcher-done', say('Build logs finished.')));
    await workspace.write('bg-gate.txt', '');
    await model.hold('watcher-done').reached();
    model.hold('watcher-done').release();
    await product.waitIdle();
    await product.expectReply('Build logs finished.');
  },
);
