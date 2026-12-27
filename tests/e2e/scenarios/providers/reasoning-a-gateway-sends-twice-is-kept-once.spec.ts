import { chatChunks, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const THOUGHT = 'Compare the two tides first.';

scenario('keeps one copy of the reasoning a gateway sends under two names, also after a restart', { provider: { type: 'openai', capabilities: ['tool_use', 'thinking'] } }, async ({ product, model }) => {
  const pieces = [THOUGHT.slice(0, 12), THOUGHT.slice(12)];
  model.expectCacheBreak('the reasoning effort is only sent once the gateway has returned reasoning', { at: 'header' });
  model.script(
    chatChunks([...pieces.map((piece) => ({ reasoning: piece, reasoning_content: piece })), { content: 'Leave at high tide.' }], { finish: 'stop' }),
    say('At six.'),
    say('Yes, at six.'),
  );

  await product.send('When do I sail?');
  await product.waitIdle();
  await product.expectReply('Leave at high tide.');
  await product.send('When is that?');
  await product.waitIdle();
  await product.expectReply('At six.');
  await product.restart();
  await product.send('Sure?');
  await product.waitIdle();
  await product.expectReply('Yes, at six.');

  for (const request of model.requests('main').slice(1)) {
    const replayed = (request.body as { messages: Record<string, unknown>[] }).messages.find((message) => message['role'] === 'assistant');
    expect([replayed?.['reasoning_content'], replayed?.['reasoning']], '同一段思考的两个字段各保留一份，没有拼成两遍').toEqual([THOUGHT, THOUGHT]);
  }
});
