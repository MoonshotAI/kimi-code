import { bash, held, say, type ReplyStep } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'steers a message into the running turn while the model writes and while a command runs',
  { except: { acp: 'ACP has no way to send a message while a turn runs: the editor waits for the session/prompt answer before it sends the next one.' } },
  async ({ product, model, workspace }) => {
    const draft = 'Draft the release notes.';
    const profile = 'Use the release profile.';
    const build = 'Run the slow build.';
    const target = 'Build the release target.';
    const built = 'Built the release target.';
    const command = "printf 'rea%s\\n' dy; while [ ! -f gate.txt ]; do sleep 0.1; done; printf 'buil%s\\n' t";
    const answerTarget = (): ReplyStep => held('answering-target', say(built), 0);
    model.script(
      held('drafting', say(['Drafting the ', 'notes now.']), 1),
      say('Drafting them with the release profile.'),
      bash(command),
      (request) => {
        if (request.userTextsSinceReply.includes(target)) return answerTarget();
        model.script(answerTarget());
        return say('Finished the slow build.');
      },
    );

    await product.send(draft);
    await model.hold('drafting').reached();
    await product.steer(profile);
    await product.waitIdle();
    const replying = model.requests('main');
    expect(replying.map((request) => request.state), '输出时插话，旧请求被产品取消且重发完成').toEqual(['aborted', 'finished']);
    expect(replying[1]?.userTextsSinceReply.at(-1), '输出时的插话进入重发请求的最新提示').toBe(profile);
    await product.expectReply('Drafting them with the release profile.');

    await product.send(build);
    await product.approve();
    await product.expectTool({ name: 'Bash', target: command, status: 'running', output: 'ready' });
    await product.steer(target);
    expect(model.requests('main'), '命令运行中插话，尚未结束时不另发请求').toHaveLength(3);
    await workspace.write('gate.txt', '');
    const answered = await model.hold('answering-target').reached();
    expect(answered.userTextsSinceReply.at(-1), '命令运行时的插话最终成为模型的最新提示').toBe(target);
    expect(answered.texts('tool').join('\n'), '命令运行时插话，模型仍收到命令的 built 输出').toMatch(/(^|\n)built(\n|$)/);
    const roles = answered.view.messages.map((message) => message.role);
    expect(roles.lastIndexOf('tool'), '命令结果先于插话交给模型').toBeLessThan(roles.lastIndexOf('user'));
    model.hold('answering-target').release();
    await product.waitIdle();
    const running = model.requests('main').slice(2);
    expect(running.map((request) => request.state), '命令运行时插话，相关模型请求均正常完成').toEqual(running.map(() => 'finished'));
    await product.expectReply(built);

    for (const text of [draft, profile, build, target]) await product.expectTranscript(text);
  },
);
