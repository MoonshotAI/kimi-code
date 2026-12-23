import { agent, batch, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'stopping an editor turn cancels both foreground agents before the next prompt',
  { onlyOn: ['acp'], reason: 'The editor receives the cancelled session/prompt response separately from child request termination.' },
  async ({ product, model }) => {
    const first = { prompt: 'Check the balances.', description: 'Check balances' };
    const second = { prompt: 'Review the dates.', description: 'Check dates' };
    const totals = 'The account totals are ready.';
    const dates = 'The dates have been verified.';
    model.script(batch(agent(first), agent(second)), say('Ready for new work.'));
    const balances = model.scriptFor(first.prompt, held('balances', say(totals)));
    const calendar = model.scriptFor(second.prompt, held('dates', say(dates)));

    await product.send('Run two reviews in parallel.');
    const pending = [model.hold('balances'), model.hold('dates')];
    try {
      await Promise.all(pending.map((request) => request.reached()));
      await product.stop();
      await expect.poll(() => [balances, calendar].map((lane) => lane.requests().map((request) => request.state)), {
        message: '编辑器停止回合后两个前台子任务的模型请求都应中止',
      }).toEqual([['aborted'], ['aborted']]);
    } finally {
      for (const request of pending) request.release();
    }
    await product.waitIdle();
    await product.send('What can we do now?');
    await product.waitIdle();
    await product.expectReply('Ready for new work.');
    const requests = model.requests('main');
    expect(requests, '中止后不自行汇总，只响应下一条用户提问').toHaveLength(2);
    expect(requests[1]!.userTextsSinceReply.at(-1), '下一轮回答的是用户的新问题').toBe('What can we do now?');
    for (const discarded of [totals, dates]) {
      await product.expectAbsent(discarded);
      expect(requests[1]!.rawBody, '未完成的子任务结果不进入新一轮上下文').not.toContain(discarded);
    }
  },
);
