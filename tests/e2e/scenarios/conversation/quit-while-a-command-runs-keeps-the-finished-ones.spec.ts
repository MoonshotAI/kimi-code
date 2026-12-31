import { bash, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const PUBLISH = `if [ -r /proc/$$/winpid ]; then cat /proc/$$/winpid > publish.pid; else echo $$ > publish.pid; fi
echo started >> publish.log
echo ready
while :; do sleep 0.1; done
`;

scenario(
  'keeps the finished command and marks the running one as failed when the user quits, runs neither again, and carries on when asked',
  {
    workspace: { 'publish.sh': PUBLISH },
    except: { acp: 'Over ACP the editor runs the commands: closing it ends the running one before kimi acp can, so there is nothing of the product to check.' },
  },
  async ({ product, model, workspace }) => {
    const build = 'echo built >> build.log; echo $((40 + 2)) files';
    const publish = 'bash publish.sh; true';
    const check = 'echo checked > check.log';
    const prompt = 'Build it, then publish it.';
    model.script(bash(build), bash(publish));

    await product.send(prompt);
    await product.approve();
    await product.approve();
    await product.expectTool({ name: 'Bash', target: publish, status: 'running', output: 'ready' });
    await product.restartDuringTurn();
    await workspace.expectExited('publish.pid');
    await product.waitIdle();
    await product.expectTranscript(prompt);
    await product.expectTool({ name: 'Bash', target: build, status: 'done', output: '42 files' });
    await product.expectTool({ name: 'Bash', target: publish, status: 'failed' });
    expect(model.requests('main'), '重开后等用户说话，不自己接着做').toHaveLength(2);

    model.script(bash(check), say('Built, and publishing was cut off.'));
    await product.send('Go on.');
    await product.approve();
    await product.waitIdle();
    await product.expectReply('Built, and publishing was cut off.');
    const results = model.requests('main')[2]!.texts('tool');
    expect(results, '两条命令各有一个结果').toHaveLength(2);
    expect(results[0], '模型仍能看到已经做完的命令的结果').toContain('42 files');
    expect(results[1], '模型知道另一条没有做完').toContain('ERROR');
    await workspace.expectFile('build.log', 'built\n');
    await workspace.expectFile('publish.log', 'started\n');
    await workspace.expectFile('check.log', 'checked\n');
  },
);
