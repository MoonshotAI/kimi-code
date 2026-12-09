import { agent, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'does not call the model on its own when the user reopens a session whose background subagent was still running, and tells it once that the task stopped',
  {},
  async ({ product, model }) => {
    const started = 'Started the count in the background.';
    const after = 'The count stopped when the product closed.';
    model.script(agent({ prompt: 'Count the files.', description: 'count files', run_in_background: true }), say(started));
    model.lane('subagent').script(held('counting', say('42 files')));

    await product.send('Count the files in the background.');
    const counting = await model.hold('counting').reached();
    await product.waitIdle();
    await product.expectReply(started);

    await product.restart();
    expect(counting.state, '关闭产品时仍在运行的子 agent 请求被产品取消').toBe('aborted');
    expect(model.requests('main'), '重开后等待用户发话，主通道不自行请求模型').toHaveLength(2);

    model.script(say(after));
    await product.send('What happened to the count?');
    await product.waitIdle();
    await product.expectReply(after);

    const requests = model.requests('main');
    expect(requests, '重开后用户追问只增加一个主通道请求').toHaveLength(3);
    expect(requests[2]?.texts('user').join('\n').split('source_kind="background_task"'), '重开后的追问只带一次后台任务停止通知').toHaveLength(2);
    expect(requests[2]?.texts('user').join('\n'), '后台任务通知没有变成无法阅读的对象字符串').not.toContain('[object Object]');
    expect(requests[2]?.userTextsSinceReply.at(-1), '后台停止通知没有挤掉用户的新问题').toBe('What happened to the count?');
    expect(model.requests('subagent'), '重开后没有重新启动后台子 agent').toHaveLength(1);
  },
);
