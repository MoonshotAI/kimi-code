import { bash, batch, say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

function results(request: ModelRequest | undefined): readonly (readonly [command: string, result: string])[] {
  const messages = request?.view.messages ?? [];
  return messages
    .flatMap((message) => message.calls)
    .map((call) => [
      (JSON.parse(call.arguments) as { command: string }).command,
      messages.filter((message) => message.role === 'tool' && message.callId === call.id).map((message) => message.text).join('\n---\n'),
    ] as const);
}

scenario(
  'runs the two commands the user approves, leaves out the one in between that the user rejects, and tells the model which is which, also after a restart',
  { workspace: { 'notes.txt': 'keep me\n' } },
  async ({ product, model, workspace }) => {
    const build = "printf 'built\\n' | tee build.txt";
    const overwrite = "printf 'gone\\n' | tee notes.txt";
    const check = "printf 'checked\\n' | tee check.txt";
    const outcomes = [
      [build, expect.stringMatching(/^(?!.*rejected).*built/s)],
      [overwrite, expect.stringContaining('was not run because the user rejected the approval request')],
      [check, expect.stringMatching(/^(?!.*rejected).*checked/s)],
    ];
    const shown = async () => {
      await product.expectTool({ name: 'Bash', target: build, status: 'done' });
      await product.expectTool({ name: 'Bash', target: overwrite, status: 'rejected' });
      await product.expectTool({ name: 'Bash', target: check, status: 'done' });
    };
    model.script(batch(bash(build), bash(overwrite), bash(check)), say('Built and checked. The notes are as they were.'), say('You rejected the reset.'));

    await product.send('Build, reset the notes and check.');
    await product.expectApproval({ name: 'Bash', target: build });
    await product.approve();
    await product.expectApproval({ name: 'Bash', target: overwrite });
    await product.reject();
    await product.expectApproval({ name: 'Bash', target: check });
    await product.approve();
    await product.waitIdle();

    await product.expectReply('Built and checked. The notes are as they were.');
    await shown();
    await workspace.expectFile('build.txt', 'built\n');
    await workspace.expectFile('check.txt', 'checked\n');
    await workspace.expectFile('notes.txt', 'keep me\n');
    expect(results(model.requests('main')[1]), '三条命令各有一个结果，拒绝只记在被拒绝的那一条上').toEqual(outcomes);

    await product.restart();
    await shown();
    await product.send('Why are the notes unchanged?');
    await product.waitIdle();
    await product.expectReply('You rejected the reset.');
    expect(model.requests('main'), '三条命令只请求一次后续回复，重启后的追问再请求一次').toHaveLength(3);
    expect(results(model.requests('main')[2]), '重启后模型仍然知道哪一条被拒绝').toEqual(outcomes);
  },
);
