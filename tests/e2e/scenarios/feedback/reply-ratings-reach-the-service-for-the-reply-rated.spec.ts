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
    await product.rateReply('The second plan.', 'down', { reasons: ['incorrect'], text: 'It skipped the tests.' });
    await product.rateReply('The first plan.', 'none');
    await product.rateReply('The first plan.', 'down', { reasons: ['lost_context', 'other'], conversation: true });
    await expect.poll(() => kimi.feedback()[2]?.uploads[0]?.completion, { timeout: 30_000 }).toBeDefined();

    const [liked, disliked, again, ...more] = kimi.feedback();
    expect(more).toEqual([]);
    expect(info(liked)).toMatchObject({ kind: 'turn', rating: 'up' });
    expect(info(disliked)).toMatchObject({ kind: 'turn', rating: 'down' });
    expect(info(again)).toMatchObject({ kind: 'turn', rating: 'down' });
    expect(info(again)['turn_id']).toBe(info(liked)['turn_id']);
    expect(info(again)['reply_id']).toBe(info(liked)['reply_id']);
    expect(info(disliked)['turn_id']).not.toBe(info(liked)['turn_id']);
    expect(info(disliked)['reply_id']).not.toBe(info(liked)['reply_id']);
    expect(liked?.updates).toEqual([{ feedback_id: liked?.id, info: { cancel: true } }]);
    expect(liked?.uploads).toEqual([]);
    expect(disliked?.updates).toEqual([{ feedback_id: disliked?.id, content: 'It skipped the tests.', info: { reasons: ['incorrect'], upload_session: false } }]);
    expect(disliked?.uploads).toEqual([]);
    expect(again?.updates).toHaveLength(1);
    expect(again?.updates[0]).toMatchObject({ feedback_id: again?.id, info: { reasons: ['lost_context', 'other'], upload_session: true } });
    expect(again?.uploads).toHaveLength(1);
    expect(again?.uploads[0]?.request).toMatchObject({ file_name: 'session.zip' });
    const sessions = new Set([liked, disliked, again].map((record) => record?.body['session_id']));
    expect(sessions.size).toBe(1);
    expect(sessions.has('global')).toBe(false);

    await product.restart();
    await product.expectReply('The second plan.');
    await product.rateReply('The second plan.', 'up');
    const afterRestart = kimi.feedback()[3];
    expect(info(afterRestart)).toMatchObject({ kind: 'turn', rating: 'up', turn_id: info(disliked)['turn_id'], reply_id: info(disliked)['reply_id'] });
    expect(afterRestart?.body['session_id']).toBe(liked?.body['session_id']);
    await product.send('Are you there?');
    await product.waitIdle();
    await product.expectReply('Still here.');
  },
);
