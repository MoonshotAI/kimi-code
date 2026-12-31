import { finishWith, httpError, say, type Step } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, scenario } from '../../support/scenario';

const [anthropic, google] = PROTOCOLS;
const REASON = 'The request was rejected because it was considered high risk';

const REFUSAL = 'ACP reports a refusal as the stop reason of the turn, not as an error the editor shows.';

interface Block {
  readonly title: string;
  readonly provider: typeof KIMI.provider;
  readonly blocked: Step;
  readonly shown: string;
  readonly refusal?: true;
}

const BLOCKS: readonly Block[] = [
  { title: 'the Kimi service refuses the request', provider: KIMI.provider, blocked: httpError(400, { type: 'content_filter', message: REASON }), shown: REASON },
  { title: 'a Claude model declines to answer', provider: anthropic!.provider, blocked: finishWith('filtered', say('')), shown: 'filter', refusal: true },
  { title: 'a Gemini model stops for safety', provider: google!.provider, blocked: finishWith('filtered', say('')), shown: 'filter', refusal: true },
];

for (const { title, provider, blocked, shown, refusal } of BLOCKS) {
  scenario(`fails the turn with a reason, without retrying, when ${title}, and answers the next message`, { provider, ...(refusal ? { except: { acp: REFUSAL } } : {}) }, async ({ product, model }) => {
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

for (const { title, provider, blocked } of BLOCKS.filter((block) => block.refusal)) {
  scenario(`ends the turn without retrying when ${title}, and answers the next message of the editor`, { provider, onlyOn: ['acp'], reason: REFUSAL }, async ({ product, model }) => {
    model.script(blocked, say('The gardens open at ten.'));

    await product.send('Describe the example.');
    await product.waitIdle();
    expect(model.requests('main'), '内容被拦时重试没有用，只请求一次').toHaveLength(1);

    await product.send('When do the gardens open?');
    await product.waitIdle();
    await product.expectReply('The gardens open at ten.');
  });
}
