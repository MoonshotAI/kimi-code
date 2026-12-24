import { askUserQuestion, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'gives the model an answer for each of the questions it asked together, and still shows them after a restart',
  { exceptVariants: { 'bare-editor': 'An editor without forms gets a permission request, which carries a single question.' } },
  async ({ product, model }) => {
    const target = 'Where should the release go?';
    const pace = 'How should it roll out?';
    const review = 'Who should approve it?';
    model.script(
      askUserQuestion({
        questions: [
          { question: target, header: 'Target', options: [{ label: 'Staging' }, { label: 'Production' }] },
          { question: pace, header: 'Pace', options: [{ label: 'All at once' }, { label: 'Canary first' }] },
          { question: review, header: 'Review', options: [{ label: 'The author' }, { label: 'The whole team' }] },
        ],
      }),
      say('The release plan is ready.'),
      say('Production comes first.'),
    );

    await product.send('Plan the release.');
    await product.answerEach(['Production', 'Canary first', 'The author']);
    await product.waitIdle();
    await product.expectReply('The release plan is ready.');

    const requests = model.requests('main');
    expect(requests, '几个问题一起答完后，只向模型回传一次').toHaveLength(2);
    expect(requests[1]?.texts('tool').map((text) => JSON.parse(text) as unknown), '每个问题对上自己的答案').toEqual([
      { answers: { [target]: 'Production', [pace]: 'Canary first', [review]: 'The author' } },
    ]);

    await product.restart();
    await product.expectReply('The release plan is ready.');
    for (const question of [target, pace, review]) await product.expectTool({ name: 'AskUserQuestion', target: question, status: 'done' });
    await product.send('Where do we start?');
    await product.waitIdle();
    await product.expectReply('Production comes first.');
    expect(model.requests('main').at(-1)?.texts('tool'), '重启后追问，三个答案原样留在历史里').toEqual(requests[1]?.texts('tool'));
  },
);
