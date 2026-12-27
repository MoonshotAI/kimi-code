import { agent, httpError, rawResponse, say, type Step } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const REASONS: readonly (readonly [name: string, reason: string, answer: Step])[] = [
  ['the message of the model service', 'The example service has no such model.', httpError(404, { message: 'The example service has no such model.' })],
  ['the status of a gateway error page', '403 Forbidden', rawResponse({ status: 403, headers: { 'content-type': 'text/html' }, chunks: ['<html><head><title>403 Forbidden</title></head><body><h1>403 Forbidden</h1></body></html>'] })],
];

for (const [name, reason, answer] of REASONS) {
  scenario(`tells the model why its subagent failed, with ${name}`, {}, async ({ product, model }) => {
    model.script(agent({ prompt: 'Count the files.', description: 'count files' }), say('The helper could not start.'));
    model.lane('subagent').script(answer);

    await product.send('Count the files with a subagent.');
    await product.waitIdle();
    await product.expectReply('The helper could not start.');

    const told = model.requests('main')[1]?.texts('tool').at(-1);
    expect(told, '主对话的模型读到子 agent 失败的真实原因').toContain(reason);
    expect(told, '原因是能读的文字').not.toContain('[object');
  });
}
