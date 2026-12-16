import { call, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'runs a swarm from the terminal command and reports both results when the second member finishes first',
  {
    onlyOn: ['tui'],
    reason: 'The terminal shows the active swarm as a grid of numbered cells.',
  },
  async ({ product, model }) => {
    const swarm = { description: 'Review records', subagent_type: 'explore', prompt_template: 'Check {{item}}.', items: ['north', 'south'] };
    model.script(call('AgentSwarm', swarm), say('The two records balance.'));
    model.scriptFor('Check north.', held('north', say('North has seven.')));
    model.scriptFor('Check south.', held('south', say('South has three.')));
    await product.setSwarmMode('on');
    await product.send('Compare the records.');
    await model.hold('north').reached();
    await model.hold('south').reached();
    try {
      await product.expectSwarmProgress(swarm.description, ['north', 'south']);
      model.hold('south').release();
      await product.expectSwarmProgress(swarm.description, ['north', '✓ South has three.']);
      expect(model.requests('main'), '北侧任务尚未结束时，主模型没有提前收到结果').toHaveLength(1);
    } finally {
      model.hold('south').release();
      model.hold('north').release();
    }
    await product.waitIdle();
    await product.expectReply('The two records balance.');
    const reports = model.requests('main')[1]?.texts('tool');
    expect(reports, '\u4e24\u4e2a\u6210\u5458\u53ea\u5411\u4e3b\u6a21\u578b\u8fd4\u56de\u4e00\u4efd\u6c47\u603b').toHaveLength(1);
    expect(reports?.[0], '\u5317\u4fa7\u4efb\u52a1\u5bf9\u5e94\u4e03\u6761\u8bb0\u5f55').toContain('item="north" outcome="completed">North has seven.</subagent>');
    expect(reports?.[0], '\u5357\u4fa7\u4efb\u52a1\u5bf9\u5e94\u4e09\u6761\u8bb0\u5f55').toContain('item="south" outcome="completed">South has three.</subagent>');
    expect(model.requests('main'), '主模型仅获得一次汇总').toHaveLength(2);
  },
);
