import { finishWith, httpError, say, type Step } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, scenario } from '../../support/scenario';

const [anthropic, google] = PROTOCOLS;
const REASON = 'The request was rejected because it was considered high risk';

const BLOCKS: readonly { readonly title: string; readonly provider: typeof KIMI.provider; readonly blocked: Step; readonly shown: string }[] = [
  { title: 'the Kimi service refuses the request', provider: KIMI.provider, blocked: httpError(400, { type: 'content_filter', message: REASON }), shown: REASON },
  { title: 'a Claude model declines to answer', provider: anthropic!.provider, blocked: finishWith('filtered', say('')), shown: 'filter' },
  { title: 'a Gemini model stops for safety', provider: google!.provider, blocked: finishWith('filtered', say('')), shown: 'filter' },
];

for (const { title, provider, blocked, shown } of BLOCKS) {
  scenario(`fails the turn with a reason, without retrying, when ${title}, and answers the next message`, { provider }, async ({ product, model }) => {
    model.script(blocked, say('The gardens open at ten.'));

    await product.send('Describe the example.');
    await product.waitIdle();
    await product.expectError(shown);
    expect(model.requests('main'), '内容被拦时重试没有用，只请求一次').toHaveLength(1);

    await product.send('When do the gardens open?');
    await product.waitIdle();
    await product.expectReply('The gardens open at ten.');
  });
}
