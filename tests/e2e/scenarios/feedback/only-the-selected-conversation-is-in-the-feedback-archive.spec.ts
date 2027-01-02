import { say } from '@moonshot-ai/testkit/model';

import { expect, feedbackArchive, scenario } from '../../support/scenario';

scenario(
  'shares only the selected session in feedback and attaches a rating to the chosen reply after switching sessions',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'The window lets users include the conversation in general feedback and in a reply rating.',
    kimiAccount: true,
  },
  async ({ product, model, kimi }) => {
    const first = 'Plan the river crossing.';
    const reply = 'Look for the copper buoy.';
    const next = 'Find a landing site.';
    const second = 'Use the sheltered inlet.';
    const unrelated = 'Plan the ridge crossing.';
    const otherReply = 'Bring the cobalt lantern.';
    model.script(say(reply), say(second), say(otherReply), say('The first route.'));
    await product.send(first);
    await product.waitIdle();
    await product.expectReply(reply);
    await product.send(next);
    await product.waitIdle();
    await product.expectReply(second);
    await product.newSession();
    await product.send(unrelated);
    await product.waitIdle();
    await product.expectReply(otherReply);
    await product.signIn();

    await product.sendFeedback('Check the route.', { conversation: true });
    await expect.poll(() => kimi.feedback()[0]?.uploads[0]?.completion, { message: '当前会话已传到反馈服务', timeout: 30_000 }).toBeDefined();
    const general = kimi.feedback()[0]!;
    expect(general.uploads, '勾选附上会话时恰好上传一份归档').toHaveLength(1);
    const b = feedbackArchive(general.uploads[0]?.bytes);
    await product.expectSessionTarget(otherReply, b.id);
    await product.openSession(first);
    await product.expectReply(second);
    await product.rateReply(reply, 'down', { reasons: ['incorrect_or_incomplete'], conversation: true });
    await expect.poll(() => kimi.feedback()[1]?.uploads[0]?.completion, { message: '切回后评价附带的归档已传完', timeout: 30_000 }).toBeDefined();

    const records = kimi.feedback();
    expect(records, '反馈与评价没有重复创建').toHaveLength(2);
    const rated = records[1]!;
    expect(rated.uploads, '给指定回复的评价只附带一个归档').toHaveLength(1);
    const a = feedbackArchive(rated.uploads[0]?.bytes);
    const info = rated.body['info'] as Record<string, unknown>;
    expect(info, '评价带有明确的回合和回复标识').toMatchObject({ kind: 'turn', rating: 'down', turn_id: expect.any(String), reply_id: expect.any(String) });
    await product.expectSessionTarget(reply, a.id, String(info['reply_id']));
    expect(a.id, '两次附件来自不同的会话').not.toEqual(b.id);
    expect(rated?.body['session_id'], '评价会话与已上传的清单一致').toBe(a.id);
    expect(general?.body['session_id'], '反馈会话与已上传的清单一致').toBe(b.id);
    for (const text of [first, reply, next, second]) {
      expect(a.hasWireText(text), '评价的归档含有原会话的真实消息').toBe(true);
      expect(b.filesContaining(text), '普通反馈归档不含另一个会话的内容').toEqual([]);
    }
    for (const text of [unrelated, otherReply]) {
      expect(b.hasWireText(text), '普通反馈归档含有选中会话的真实消息').toBe(true);
      expect(a.filesContaining(text), '评价归档不含刚才打开的其他会话').toEqual([]);
    }
    await product.send('Which route?');
    await product.waitIdle();
    await product.expectReply('The first route.');
    expect(model.requests('main')[3]?.texts('assistant'), '切回并发出评价后仍然只延续第一份会话').toEqual([reply, second]);
    expect(model.requests('main').map(r => r.userTextsSinceReply), '提交反馈、切换和评价没有生成额外对话').toEqual([[first], [next], [unrelated], ['Which route?']]);
  },
);
