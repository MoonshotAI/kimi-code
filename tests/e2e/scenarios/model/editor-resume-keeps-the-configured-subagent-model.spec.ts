import { agent, say } from '@moonshot-ai/testkit/model';

import { DEFAULT_MODEL, expect, scenario } from '../../support/scenario';

scenario(
  'uses the configured model and effort for a new helper after the editor resumes the session without changing the main model',
  {
    onlyOn: ['acp'],
    reason: 'An ACP editor resumes its own transcript with session/resume and has no subagent model picker.',
    config: {
      models: {
        helper: { provider: 'testkit', model: 'testkit-helper', maxContextSize: 262_144, capabilities: ['thinking'], supportEfforts: ['low', 'high'], defaultEffort: 'low' },
      },
      extra: { secondary_model: { default_model: 'helper', models: { helper: { effort: 'high' } } } },
    },
  },
  async ({ product, model }) => {
    const first = 'Ask a helper to inspect the schedule.';
    const second = 'Ask a new helper about the deadline.';
    model.script(
      agent({ prompt: 'Check the schedule.', description: 'Review the schedule' }),
      say('The schedule was checked.'),
      agent({ prompt: 'Check the deadline.', description: 'Review the deadline' }),
      say('The deadline was checked.'),
    );
    model.lane('subagent').script(say('Opening time is noon.'), say('Closing time is six.'));

    await product.send(first);
    await product.waitIdle();
    await product.expectReply('The schedule was checked.');
    await product.reconnect();
    await product.send(second);
    await product.waitIdle();
    await product.expectReply('The deadline was checked.');

    const helpers = model.requests('subagent');
    expect(helpers.map(request => request.view.model), '编辑器接回会话前后，新子任务都使用配置中的独立模型').toEqual(['testkit-helper', 'testkit-helper']);
    expect(helpers.map(request => request.body), '子任务使用配置的高思考强度，覆盖模型默认的低强度').toMatchObject([
      { thinking: { type: 'enabled', effort: 'high' } },
      { thinking: { type: 'enabled', effort: 'high' } },
    ]);
    const main = model.requests('main');
    expect(main.map(request => request.view.model), '接回前后主会话四次请求始终使用主模型').toEqual(Array(4).fill(DEFAULT_MODEL.modelName));
    expect(main[2]?.texts('assistant'), '编辑器接回后，主模型保留上轮答复').toContain('The schedule was checked.');
    expect(main[2]?.userTextsSinceReply, '接回后只发新问题').toEqual([second]);
    expect(main[1]?.texts('tool').join('\n'), '首次子任务结果交回主模型').toContain('Opening time is noon.');
    expect(main[3]?.texts('tool').at(-1), '接回后新子任务的结果交回主模型').toContain('Closing time is six.');
  },
);
