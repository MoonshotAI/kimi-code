import { httpError, say } from '@moonshot-ai/testkit/model';

import { expect, KIMI, PROTOCOLS, RESPONSES, scenario } from '../../support/scenario';

const REFUSALS: Readonly<Record<string, { readonly type: string; readonly message: string }>> = {
  Kimi: { type: 'invalid_request_error', message: 'Invalid request: Your request exceeded model token limit: 1048576 (requested: 1056744)' },
  Anthropic: { type: 'invalid_request_error', message: 'prompt is too long: 214315 tokens > 200000 maximum' },
  Google: { type: 'INVALID_ARGUMENT', message: 'The input token count (1048999) exceeds the maximum number of tokens allowed (1048576).' },
  'OpenAI Responses': { type: 'invalid_request_error', message: 'Your input exceeds the context window of this model. Please adjust your input and try again.' },
};

for (const { name, provider, answer } of [KIMI, ...PROTOCOLS, RESPONSES]) {
  scenario(`shortens the conversation and answers when the service finds it too long, on a model with the ${name} protocol`, { provider }, async ({ product, model }) => {
    const { type, message } = REFUSALS[name]!;
    const summary = 'The harbour visit is planned for Friday.';
    const question = 'What should I pack?';
    model.lane('compaction').script(say(summary));
    model.script(answer('plan', 'Friday suits the harbour visit.'), httpError(400, { type, message }), answer('pack', 'Pack a raincoat.'));

    await product.send('Which day suits the harbour visit?');
    await product.waitIdle();
    await product.expectReply('Friday suits the harbour visit.');
    await product.send(question);
    await product.waitIdle();
    await product.expectReply('Pack a raincoat.');

    expect(model.requests().map((request) => request.lane), '超长后压缩一次，再问一次原来的问题').toEqual(['main', 'main', 'compaction', 'main']);
    const rebuilt = model.requests('main').at(-1);
    expect(rebuilt?.texts('user').some((text) => text.includes(summary)), '从摘要接着回答').toBe(true);
    expect(rebuilt?.texts('user').filter((text) => text.includes(question)), '原来的问题保留一次').toHaveLength(1);
  });
}
