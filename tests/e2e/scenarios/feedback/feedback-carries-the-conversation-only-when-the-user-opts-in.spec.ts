import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'sends feedback without the conversation unless the user ticks it, and uploads the conversation once when ticked',
  {
    kimiAccount: true,
    onlyOn: ['web'],
    reason:
      'Feedback needs a signed-in Kimi account. The terminal UI and Desktop sign in through the system browser, which the driver cannot reach yet, and ACP has no request that sends feedback.',
  },
  async ({ product, model, kimi }) => {
    model.script(say('The deploy script looks fine.'));
    await product.send('Check the deploy script.');
    await product.waitIdle();
    await product.expectReply('The deploy script looks fine.');
    await product.signIn();

    await product.sendFeedback('The review missed nothing.');
    await product.sendFeedback('Please look at this review.', { conversation: true });
    await expect.poll(() => kimi.feedback()[1]?.uploads[0]?.completion, { timeout: 30_000 }).toBeDefined();

    const [plain, shared, ...more] = kimi.feedback();
    expect(more).toEqual([]);
    expect(plain?.body).toMatchObject({ content: 'The review missed nothing.', info: { upload_session: false } });
    expect(plain?.uploads).toEqual([]);
    expect(shared?.body).toMatchObject({ content: 'Please look at this review.', info: { upload_session: true } });
    expect(shared?.uploads).toHaveLength(1);
    expect(shared?.uploads[0]?.request).toMatchObject({ file_name: 'session.zip' });
    expect(plain?.body['session_id']).toBe(shared?.body['session_id']);
    expect(plain?.body['session_id']).not.toBe('global');
  },
);
