import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'runs nothing when the user quits while a command waits for approval, and asks again when the model tries again',
  { except: { tui: 'At the terminal every key that would quit answers the approval first.' } },
  async ({ product, model, workspace }) => {
    const prepare = 'echo ready >> prepare.log; echo $((40 + 2)) files';
    const deploy = 'echo deployed >> deploy.log';
    const prompt = 'Prepare it, then deploy it.';
    model.script(bash(prepare), bash(deploy));

    await product.send(prompt);
    await product.approve();
    await product.expectApproval({ name: 'Bash', target: deploy });
    await product.restartDuringTurn();
    await product.waitIdle();
    await product.expectTranscript(prompt);
    await product.expectTool({ name: 'Bash', target: prepare, status: 'done', output: '42 files' });
    await product.expectTool({ name: 'Bash', target: deploy, status: 'failed' });
    await workspace.expectMissing('deploy.log');
    expect(model.requests('main'), '重开后等用户说话，不自己接着做').toHaveLength(2);

    model.script(bash(deploy), say('Deployed.'));
    await product.send('Go on.');
    await product.expectApproval({ name: 'Bash', target: deploy });
    await workspace.expectMissing('deploy.log');
    await product.approve();
    await product.waitIdle();
    await product.expectReply('Deployed.');
    const results = model.requests('main')[2]!.texts('tool');
    expect(results, '两条命令各有一个结果').toHaveLength(2);
    expect(results[0], '模型仍能看到已经做完的命令的结果').toContain('42 files');
    expect(results[1], '模型知道等批准的那条没有做').toContain('ERROR');
    await workspace.expectFile('prepare.log', 'ready\n');
    await workspace.expectFile('deploy.log', 'deployed\n');
  },
);
