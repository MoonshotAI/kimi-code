import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'sends feedback without the conversation unless the user ticks it, and uploads the conversation once when ticked',
  {
    kimiAccount: true,
    onlyOn: ['desktop', 'web'],
    reason: 'Feedback goes out from the /feedback dialog of Desktop and Web. The driver does not drive the panel the terminal UI opens for /feedback yet, and ACP has no request that sends feedback.',
  },
  async ({ product, model, kimi }) => {
    model.script(say('The deploy script looks fine.'));
    await product.send('Check the deploy script.');
    await product.waitIdle();
    await product.expectReply('The deploy script looks fine.');
    await product.signIn();

    await product.sendFeedback('The review missed nothing.');
    await product.sendFeedback('Please look at this review.', { conversation: true });
    await expect.poll(() => kimi.feedback()[1]?.uploads[0]?.completion, { message: '用户勾选附上对话后，会话归档已完成上传', timeout: 30_000 }).toBeDefined();

    const [plain, shared, ...more] = kimi.feedback();
    expect(more, '两次提交只产生两条反馈，没有重复提交').toEqual([]);
    expect(plain?.body, '未勾选时，反馈文字原样送达且标明不带会话').toMatchObject({ content: 'The review missed nothing.', info: { upload_session: false } });
    expect(plain?.uploads, '未勾选附上对话时，没有上传任何附件').toEqual([]);
    expect(shared?.body, '勾选后，反馈文字原样送达且标明带会话').toMatchObject({ content: 'Please look at this review.', info: { upload_session: true } });
    expect(shared?.uploads, '勾选附上对话后只上传一个会话归档').toHaveLength(1);
    expect(shared?.uploads[0]?.request, '现状：会话归档以 session.zip 文件名上传').toMatchObject({ file_name: 'session.zip' });
    expect(plain?.body['session_id'], '勾选与否不改变反馈所属的会话').toBe(shared?.body['session_id']);
    expect(plain?.body['session_id'], '反馈归属当前会话，而非全局反馈').not.toBe('global');
  },
);
