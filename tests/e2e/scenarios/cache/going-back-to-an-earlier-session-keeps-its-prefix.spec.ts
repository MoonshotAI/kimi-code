import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the prompt cache prefix of the earlier session when the user starts a new session and then goes back to the earlier one',
  {},
  async ({ product, model }) => {
    const earlier = 'Plan the launch checklist.';
    const later = 'Draft the release notes.';
    model.script(say('The checklist has three steps.'), say('The release notes are drafted.'), say('The checklist now has four steps.'));

    await product.send(earlier);
    await product.waitIdle();
    await product.expectReply('The checklist has three steps.');

    await product.newSession();
    await product.send(later);
    await product.waitIdle();
    await product.expectReply('The release notes are drafted.');

    await product.openSession(earlier);
    await product.expectTranscript(earlier);
    await product.expectReply('The checklist has three steps.');
    await product.expectAbsent('The release notes are drafted.');

    await product.send('Add a fourth step to the checklist.');
    await product.waitIdle();
    await product.expectReply('The checklist now has four steps.');

    const requests = model.requests('main');
    expect(requests, '前提：旧会话、新会话及返回后各发一次请求').toHaveLength(3);
    const [first, other, back] = requests;
    expect(back?.texts('user'), '回到旧会话后，模型仍收到原来的用户问题').toContain(earlier);
    expect(back?.texts('assistant'), '回到旧会话后，模型仍收到原来的回答').toContain('The checklist has three steps.');
    expect([...(back?.texts('user') ?? []), ...(back?.texts('assistant') ?? [])].some((text) => text.includes(later) || text.includes('The release notes are drafted.')), '回到旧会话后，不混入新会话的问题和回答').toBe(false);
    expect(other?.texts('user').some((text) => text.includes(earlier)), '新会话没有混入旧会话的用户问题').toBe(false);
    expect(back?.view.system, '回到旧会话后，系统提示词保持原样').toBe(first?.view.system);
    expect(back?.tools, '回到旧会话后，工具列表保持原样').toEqual(first?.tools);

    const main = model.promptCache().filter((entry) => entry.role === 'main' && !entry.rejected);
    expect(main, '提示词缓存账本完整记录两次开场和一次返回').toHaveLength(3);
    const [opened, started, returned] = main;
    expect(started?.cacheKey, '新会话使用独立的缓存键').not.toBe(opened?.cacheKey);
    expect(returned?.cacheKey, '回到旧会话后，沿用它原来的缓存键').toBe(opened?.cacheKey);
    expect(returned?.baseline, '回到旧会话后，接续它原来的请求前缀').toBe(opened?.request);
    expect(returned?.break, '返回旧会话没有打断提示词缓存').toBeUndefined();
    expect(returned?.reusedTokens, '返回后完整复用旧会话原请求的缓存前缀').toBeGreaterThanOrEqual(opened?.totalTokens ?? Number.POSITIVE_INFINITY);
    expect(model.promptCacheProblems(), '提示词缓存账本没有发现会话切换造成的异常').toEqual([]);
  },
);
