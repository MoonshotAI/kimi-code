import { agent, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'runs a subagent to the end when the config file turns the subagent timeout off',
  { config: { extra: { subagent: { timeout_ms: 0 } } } },
  async ({ product, model }) => {
    model.script(agent({ prompt: 'Count the files.', description: 'count files' }), say('The subagent counted 42 files.'));
    model.lane('subagent').script(say('42 files'));

    await product.send('Count the files with a subagent.');
    await product.waitIdle();
    await product.expectReply('The subagent counted 42 files.');

    const requests = model.requests('main');
    expect(requests, '关闭子 agent 超时后父 agent 收到一次结果').toHaveLength(2);
    const result = requests[1]?.texts('tool').join('\n') ?? '';
    expect(result, '关闭超时后父 agent 收到子 agent 的结果').toContain('42 files');
    expect(result, '超时设为零不会让子 agent 报超时').not.toContain('timed out');
  },
);
