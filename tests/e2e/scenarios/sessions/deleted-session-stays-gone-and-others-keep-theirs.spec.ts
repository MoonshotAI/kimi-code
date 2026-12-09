import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('deletes one session without touching the others, and the deleted one stays gone after a restart', {}, async ({ product, model }) => {
  model.script(say('Alpha reply.'), say('Beta reply.'), say('Gamma reply.'), say('Alpha again.'), say('Alpha once more.'), say('Gamma again.'));

  await product.send('Alpha question');
  await product.expectReply('Alpha reply.');
  await product.waitIdle();
  await product.newSession();
  await product.send('Beta question');
  await product.expectReply('Beta reply.');
  await product.waitIdle();
  await product.newSession();
  await product.send('Gamma question');
  await product.expectReply('Gamma reply.');
  await product.waitIdle();

  await product.openSession('Alpha question');
  await product.deleteSession('Beta question');
  await product.expectSessions(['Alpha question', 'Gamma question']);
  await product.send('Alpha follow-up');
  await product.expectReply('Alpha again.');
  const followUp = model.requests('main')[3];
  expect(followUp?.texts('assistant'), '删除别的会话后只保留当前会话的回复历史').toEqual(['Alpha reply.']);

  await product.waitIdle();
  await product.restart();
  await product.expectReply('Alpha again.');
  await product.expectSessions(['Alpha question', 'Gamma question']);
  await product.send('Alpha last question');
  await product.expectReply('Alpha once more.');
  await product.waitIdle();
  await product.openSession('Gamma question');
  await product.expectTranscript('Gamma reply.');
  await product.send('Gamma follow-up');
  await product.expectReply('Gamma again.');
  await product.waitIdle();
});
