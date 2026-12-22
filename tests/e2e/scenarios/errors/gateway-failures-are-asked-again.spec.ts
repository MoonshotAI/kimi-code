import { chatChunks, rawResponse, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const partial = 'The bridge is';

scenario('asks again when a gateway times out, answers with an error in a successful response or breaks off a reply with an error', { provider: { type: 'openai', capabilities: ['tool_use'] } }, async ({ product, model }) => {
  model.script(
    rawResponse({ status: 504, headers: { 'content-type': 'text/html' }, chunks: ['<html><body><h1>504 Gateway Time-out</h1></body></html>'] }),
    rawResponse({ headers: { 'content-type': 'application/json' }, chunks: [JSON.stringify({ error: { type: 'server_error', message: 'The upstream provider is gone' } })] }),
    chatChunks([{ content: partial }], { finish: 'error', error: { code: 502, message: 'The upstream provider disconnected' } }),
    say('It is open.'),
    say('Until ten.'),
  );

  await product.send('Can I cross the river?');
  await product.waitIdle();
  await product.expectReply('It is open.');
  await product.expectAbsent(partial);
  await product.send('Until when?');
  await product.waitIdle();
  await product.expectReply('Until ten.');

  const requests = model.requests('main');
  expect(requests, '三种网关故障各重试一次，追问一次').toHaveLength(5);
  expect(requests[4]?.texts('assistant'), '历史里只留下完整的答复').toEqual(['It is open.']);
});
