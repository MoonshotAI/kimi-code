import { bash, held, paced, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps a reply in one piece when a background command ends while the model is still writing it, also after a restart',
  { config: { defaultPermissionMode: 'yolo' } },
  async ({ product, model, workspace }) => {
    const reply = ['The build is running, ', 'so I will write ', 'the release notes ', 'in the meantime.'];
    const done = 'The build is done.';
    model.script(
      bash({ command: 'while [ ! -f release.txt ]; do sleep 0.1; done; echo built > built.txt', description: 'Build the app', run_in_background: true }, { id: 'build' }),
      held('half written', paced(400, say(reply)), 2),
      held('reported', say(done)),
    );

    await product.send('Start the build and write the release notes.');
    await model.hold('half written').reached();
    await product.expectReply('The build is running, so I will write');
    await workspace.write('release.txt', '');
    await expect.poll(() => workspace.read('built.txt').catch(() => ''), { message: '前提：回复写到一半时，后台命令已经做完' }).toBe('built\n');
    model.hold('half written').release();

    const report = await model.hold('reported').reached();
    expect(report.userTextsSinceReply.join('\n'), '回复写完以后，模型收到后台命令做完的通知').toContain('type="task.completed"');
    model.hold('reported').release();
    await expect.poll(() => report.state, { message: '模型汇报完构建结果', timeout: 30_000 }).toBe('finished');
    await product.waitIdle();
    await product.expectTranscript(reply.join(''));
    await product.expectTranscript(done);

    await product.restart();
    await product.expectTranscript(reply.join(''));
    await product.expectTranscript(done);

    model.script(say('Ready to publish.'));
    await product.send('Can we publish?');
    await product.waitIdle();
    await product.expectReply('Ready to publish.');
    expect(model.requests('main').at(-1)?.texts('assistant'), '重开后模型看到的也是一条完整的回复').toContain(reply.join(''));
    await workspace.expectFile('built.txt', 'built\n');
  },
);
