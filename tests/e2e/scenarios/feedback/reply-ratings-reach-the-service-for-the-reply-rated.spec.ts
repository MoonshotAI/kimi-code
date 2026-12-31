import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

function info(record: { readonly body: Record<string, unknown> } | undefined): Record<string, unknown> {
  return (record?.body['info'] ?? {}) as Record<string, unknown>;
}

scenario(
  'sends each reply rating with the turn and reply it belongs to, sends the conversation with the details only when the user ticks it, and withdraws a rating the user removes',
  {
    kimiAccount: true,
    onlyOn: ['desktop', 'web'],
    reason: 'Only Desktop and Web put rating buttons under each reply. The terminal UI only asks now and then how the whole session went, and ACP has no request that rates a reply.',
  },
  async ({ product, model, kimi }) => {
    model.script(say('The first plan.'), say('The second plan.'), say('Still here.'));
    await product.send('Plan the first step.');
    await product.waitIdle();
    await product.expectReply('The first plan.');
    await product.send('Plan the second step.');
    await product.waitIdle();
    await product.expectReply('The second plan.');
    await product.signIn();

    await product.rateReply('The first plan.', 'up');
    await product.rateReply('The second plan.', 'down', { reasons: ['incorrect_or_incomplete'], text: 'It skipped the tests.' });
    await product.rateReply('The first plan.', 'none');
    await product.rateReply('The first plan.', 'down', { reasons: ['hallucination', 'didnt_answer_my_question'], conversation: true });
    await expect.poll(() => kimi.feedback()[2]?.uploads[0]?.completion, { message: '勾选附上对话的点踩已完成会话归档上传', timeout: 30_000 }).toBeDefined();

    const [liked, disliked, again, ...more] = kimi.feedback();
    expect(more, '撤销与重新评价没有额外创建重复反馈').toEqual([]);
    expect(info(liked), '第一条回复的点赞作为回合评价送达服务').toMatchObject({ kind: 'turn', rating: 'up' });
    expect(info(disliked), '第二条回复的点踩作为回合评价送达服务').toMatchObject({ kind: 'turn', rating: 'down' });
    expect(info(again), '第一条回复重新点踩也作为回合评价送达服务').toMatchObject({ kind: 'turn', rating: 'down' });
    expect(info(again)['turn_id'], '同一条回复重新评价时仍归属原来的回合').toBe(info(liked)['turn_id']);
    expect(info(again)['reply_id'], '同一条回复重新评价时仍指向原来的回复').toBe(info(liked)['reply_id']);
    expect(info(disliked)['turn_id'], '两条不同回复的评价分别指向各自的回合').not.toBe(info(liked)['turn_id']);
    expect(info(disliked)['reply_id'], '两条不同回复的评价分别指向各自的回复').not.toBe(info(liked)['reply_id']);
    expect(liked?.updates, '用户撤销点赞后，服务只收到一次对应评价的撤回').toEqual([{ feedback_id: liked?.id, info: { cancel: true } }]);
    expect(liked?.uploads, '点赞没有上传会话或其他附件').toEqual([]);
    expect(disliked?.updates, '未勾选的点踩说明和原因原样送达且标明不带会话').toEqual([{ feedback_id: disliked?.id, content: 'It skipped the tests.', info: { reasons: ['incorrect_or_incomplete'], upload_session: false } }]);
    expect(disliked?.uploads, '未勾选附上对话的点踩没有上传任何附件').toEqual([]);
    expect(again?.updates, '重新点踩的详细说明只提交一次').toHaveLength(1);
    expect(again?.updates[0], '重新点踩的原因和附上对话的选择交给对应评价').toMatchObject({ feedback_id: again?.id, info: { reasons: ['hallucination', 'didnt_answer_my_question'], upload_session: true } });
    expect(again?.uploads, '勾选附上对话的点踩只上传一个会话归档').toHaveLength(1);
    expect(again?.uploads[0]?.request, '现状：点踩附带的会话归档名为 session.zip').toMatchObject({ file_name: 'session.zip' });
    const sessions = new Set([liked, disliked, again].map((record) => record?.body['session_id']));
    expect(sessions.size, '三次回复评价都归属同一个会话').toBe(1);
    expect(sessions.has('global'), '回复评价没有被归为全局反馈').toBe(false);

    await product.restart();
    await product.expectReply('The second plan.');
    await product.rateReply('The second plan.', 'up');
    const afterRestart = kimi.feedback()[3];
    expect(info(afterRestart), '重启后点赞仍指向原先第二条回复及其回合').toMatchObject({ kind: 'turn', rating: 'up', turn_id: info(disliked)['turn_id'], reply_id: info(disliked)['reply_id'] });
    expect(afterRestart?.body['session_id'], '重启后评价仍归属重启前的会话').toBe(liked?.body['session_id']);
    await product.send('Are you there?');
    await product.waitIdle();
    await product.expectReply('Still here.');
  },
);
