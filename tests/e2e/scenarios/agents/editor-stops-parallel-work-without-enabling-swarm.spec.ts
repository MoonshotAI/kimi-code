import { agent, batch, call, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'an editor can stop two parallel agents without allowing the model to enable Swarm',
  {
    onlyOn: ['acp'],
    reason: 'ACP has session/cancel and ordinary Agent calls but no request for a user to turn on Swarm.',
  },
  async ({ product, model }) => {
    const first = { prompt: 'Check the balances.', description: 'Check balances' };
    const second = { prompt: 'Review the dates.', description: 'Check dates' };
    model.script(
      call('AgentSwarm', { description: 'Attempt a swarm', subagent_type: 'explore', prompt_template: 'Review {{item}}.', items: ['invoices', 'bills'] }),
      say('Swarm is unavailable.'),
      batch(agent(first), agent(second)),
      say('Ready for new work.'),
    );
    const balances = model.scriptFor(first.prompt, held('balances', say('Discard these totals.')));
    const dates = model.scriptFor(second.prompt, held('dates', say('Discard these dates.')));
    await product.send('Check whether a swarm is available.');
    await product.waitIdle();
    await product.expectReply('Swarm is unavailable.');
    expect(model.requests('main')[1]?.texts('tool').join(' '), '模型无法自行打开 Swarm').toContain('Swarm mode is off');
    expect(model.requests(), '被拒绝的协作请求没有派出成员').toHaveLength(2);

    await product.send('Run two ordinary reviews.');
    await model.hold('balances').reached();
    await model.hold('dates').reached();
    try {
      await product.stop();
      await expect.poll(() => [balances.requests()[0]?.state, dates.requests()[0]?.state], {
        message: '编辑器停止当前回合时两个正在工作的成员都被取消',
      }).toEqual(['aborted', 'aborted']);
    } finally {
      model.hold('balances').release();
      model.hold('dates').release();
    }
    await product.waitIdle();
    await product.send('What can we do now?');
    await product.waitIdle();
    await product.expectReply('Ready for new work.');
    await product.expectAbsent('Discard these totals.');
    await product.expectAbsent('Discard these dates.');
    const latest = model.requests('main');
    expect(latest, '取消之后没有自行发起汇总请求').toHaveLength(4);
    expect(latest[3]?.rawBody, '未完成的结果不会进入后续请求').not.toContain('Discard these');
  },
);
