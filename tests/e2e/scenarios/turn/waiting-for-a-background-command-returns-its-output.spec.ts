import { bash, say, taskOutput } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'waits for a background command until it finishes, answers from what it printed, and does not report it twice',
  {
    except: {
      acp: 'When the wait sees its task finish, the agent ends the turn and answers in a turn it starts on its own; an ACP editor sees no start of that turn, so the steps cannot wait for its reply.',
    },
  },
  async ({ product, model, workspace }) => {
    const command = "printf 'rea%s\\n' dy; while [ ! -f gate.txt ]; do sleep 0.1; done; printf 'arti%s\\n' fact-42";
    const description = 'Run the slow build';
    model.script(
      bash({ command, description, run_in_background: true }),
      taskOutput({ timeout: 90 }),
      say('The build made its package.'),
      say('It is number forty-two.'),
    );

    await product.send('Run the slow build and tell me when it is ready.');
    await product.approve();
    await product.expectTool({ name: 'TaskOutput', status: 'running' });
    await workspace.write('gate.txt', '');
    await product.expectReply('The build made its package.');
    await product.waitIdle();
    await product.expectTool({ name: 'TaskOutput', status: 'done', outcome: 'finished' });
    await product.expectTask({ description, status: 'done', output: 'artifact-42' });
    await product.send('Which number is it?');
    await product.waitIdle();
    await product.expectReply('It is number forty-two.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '启动、等待、回答和追问各一次请求，没有多出一轮重复汇报').toEqual(['finished', 'finished', 'finished', 'finished']);
    expect(requests[2]?.view.messages.map((message) => message.text).join('\n'), '回答前模型已经拿到命令最后打印的内容').toContain('artifact-42');
    expect(requests[3]?.texts('user').filter((text) => text.includes(`${description} completed.`)).length, '完成通知最多出现一次').toBeLessThanOrEqual(1);
  },
);
