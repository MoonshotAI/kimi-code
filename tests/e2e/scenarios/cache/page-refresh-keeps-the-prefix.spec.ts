import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the prompt cache prefix, the thinking effort and the permission mode when the user refreshes the page between two turns',
  {
    onlyOn: ['web'],
    reason: 'Only Web has a page to refresh; Desktop reloads its window only from its native View menu.',
    config: {
      models: {
        testkit: {
          provider: 'testkit',
          model: 'testkit-model',
          maxContextSize: 262_144,
          capabilities: ['thinking'],
          extra: { support_efforts: ['low', 'high'], default_effort: 'low' },
        },
      },
    },
  },
  async ({ product, model }) => {
    model.script(say('Thought hard about the plan.'), say('I will go on without asking.'), say('Still thinking hard on my own.'));
    await product.setThinkingEffort('high');
    await product.send('Think hard about the plan.');
    await product.waitIdle();
    await product.expectReply('Thought hard about the plan.');

    await product.setPermissionMode('auto');
    await product.send('I will be away, keep going on your own.');
    await product.waitIdle();
    await product.expectReply('I will go on without asking.');

    await product.reloadPage();
    await product.expectTranscript('I will go on without asking.');

    await product.send('Keep going.');
    await product.waitIdle();
    await product.expectReply('Still thinking hard on my own.');

    const requests = model.requests('main');
    expect(requests, '刷新页面没有重发，三轮对话各发一次请求').toHaveLength(3);
    expect(requests.map((request) => request.body), '刷新前后各轮都保留用户选择的高思考强度').toMatchObject([
      { thinking: { type: 'enabled', effort: 'high' } },
      { thinking: { type: 'enabled', effort: 'high' } },
      { thinking: { type: 'enabled', effort: 'high' } },
    ]);
    const reminders = requests.map((request) => request.remindersSinceReply.join('\n'));
    expect(reminders[1], '刷新前，模型已收到自动权限模式生效的提醒').toContain('Auto permission mode is active');
    expect(reminders[2], '刷新后没有重复发送权限模式切换提醒').not.toContain('permission mode');
    expect(requests.map((request) => request.view.system), '刷新页面不改系统提示词').toEqual(requests.map(() => requests[0]?.view.system));
    expect(requests.map((request) => request.tools), '刷新页面不改工具列表').toEqual(requests.map(() => requests[0]?.tools));

    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '刷新后，主通道继续接续上一次请求的缓存前缀').toEqual([undefined, main[0]?.request, main[1]?.request]);
    expect(main.every((entry) => entry.break === undefined), '刷新页面没有打断提示词缓存').toBe(true);
    expect(new Set(main.map((entry) => entry.cacheKey)).size, '刷新前后始终使用同一个缓存键').toBe(1);
    expect(main[2]?.reusedTokens, '刷新后完整复用刷新前最后一次请求的缓存前缀').toBeGreaterThanOrEqual(main[1]?.totalTokens ?? Number.POSITIVE_INFINITY);
  },
);
