import { bash, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the output of a command moved to the background up to date in its open tab, from before the hand-off to the end, and opens the tab again after a restart',
  { onlyOn: ['desktop', 'web'], reason: 'Only Desktop and Web open a task beside the conversation and keep it open across a restart.' },
  async ({ product, model, workspace }) => {
    const command = "printf 'step-%s\\n' one two; while [ ! -f gate.txt ]; do sleep 0.1; done; printf 'step-%s\\n' three four";
    const description = 'Run the long job';
    model.script(bash({ command, description }), say('Moved it to the background.'), held('notified', say('The long job finished.')), say('All four steps ran.'));

    await product.send('Start the long job.');
    await product.approve();
    await product.expectTool({ name: 'Bash', target: command, status: 'running', output: 'step-two' });
    await product.background();
    await product.waitIdle();
    await product.expectReply('Moved it to the background.');
    await product.openTask(description);
    await product.expectTaskPanel({ description, output: ['step-one', 'step-two'] });

    await workspace.write('gate.txt', '');
    await model.hold('notified').reached();
    model.hold('notified').release();
    await product.waitIdle();
    await product.expectReply('The long job finished.');
    await product.expectTaskPanel({ description, output: ['step-one', 'step-two', 'step-three', 'step-four'] });
    await product.expectTask({ description, status: 'done' });
    expect(model.requests('main'), '命令转后台及完成汇报各请求模型一次').toHaveLength(3);

    await product.restart();
    await product.expectReply('The long job finished.');
    await product.expectTaskPanel({ description, output: ['step-one', 'step-two', 'step-three', 'step-four'] });
    await product.expectTask({ description, status: 'done' });

    await product.send('Did every step run?');
    await product.expectReply('All four steps ran.');
    expect(model.requests('main'), '重启后追问只增加一次模型请求').toHaveLength(4);
  },
);
