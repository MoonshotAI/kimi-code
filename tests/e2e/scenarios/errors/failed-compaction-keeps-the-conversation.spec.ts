import { httpError, say, withUsage } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const TOO_LONG = httpError(400, { type: 'invalid_request_error', message: 'Invalid request: Your request exceeded model token limit: 1048576 (requested: 1056744)' });

scenario('says why the context could not be compacted, keeps the conversation, and answers once compacting works again', {}, async ({ product, model }) => {
  const reason = 'Account balance is insufficient. Please recharge your account.';
  const summary = 'The harbour visit is planned for Friday.';
  const [unanswered, last] = ['What should I pack?', 'And which shoes?'];
  model.script(withUsage({ input: 880_000, output: 10 }, say('Friday suits the harbour visit.')), TOO_LONG, say('Pack a raincoat and boots.'));
  model.lane('compaction').script(httpError(429, { type: 'exceeded_current_quota_error', message: reason }), say(summary));

  await product.send('Which day suits the harbour visit?');
  await product.waitIdle();
  await product.expectReply('Friday suits the harbour visit.');
  await product.send(unanswered);
  await product.waitIdle();
  await product.expectError(reason);
  await product.expectTranscript('Friday suits the harbour visit.');

  await product.send(last);
  await product.waitIdle();
  await product.expectReply('Pack a raincoat and boots.');

  expect(model.requests().map((request) => request.lane), '压缩失败不重试；再问时压缩成功才回答').toEqual(['main', 'main', 'compaction', 'compaction', 'main']);
  const rebuilt = model.requests('main').at(-1);
  expect(rebuilt?.texts('user').some((text) => text.includes(summary)), '最后从摘要接着回答').toBe(true);
  for (const question of [unanswered, last]) {
    expect(rebuilt?.texts('user').filter((text) => text === question), `「${question}」交给模型一次`).toHaveLength(1);
  }
});
