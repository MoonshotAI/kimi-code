import { chatChunks, rawResponse, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const partial = 'The bridge is';

const provider = { type: 'openai', capabilities: ['tool_use'] } as const;
const STREAMED_ONCE = 'ACP has no way to take back text it already sent, so the editor keeps the broken-off part.';

const VARIANTS = [
  { title: 'asks again when a gateway times out, answers with an error in a successful response or breaks off a reply with an error', takesBack: true, where: { except: { acp: STREAMED_ONCE } } },
  { title: 'asks again after the same gateway failures and answers the editor', takesBack: false, where: { onlyOn: ['acp'], reason: STREAMED_ONCE } },
] as const;

for (const { title, takesBack, where } of VARIANTS) scenario(title, { provider, ...where }, async ({ product, model }) => {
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
  if (takesBack) await product.expectAbsent(partial);
  await product.send('Until when?');
  await product.waitIdle();
  await product.expectReply('Until ten.');

  const requests = model.requests('main');
  expect(requests, '三种网关故障各重试一次，追问一次').toHaveLength(5);
  expect(requests[4]?.texts('assistant'), '历史里只留下完整的答复').toEqual(['It is open.']);
});
