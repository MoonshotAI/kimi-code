import { askUserQuestion, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'gives the model every option the user ticked in a question that allows several',
  { onlyOn: ['tui', 'desktop', 'web'], reason: 'The editor answers a question through a permission request, which carries a single option.' },
  async ({ product, model }) => {
    const question = 'Which checks should run before a release?';
    model.script(
      askUserQuestion({ questions: [{ question, header: 'Checks', options: [{ label: 'Lint' }, { label: 'Unit tests' }, { label: 'Smoke test' }], multi_select: true }] }),
      say('Two checks will run.'),
    );

    await product.send('Help me set up the release checks.');
    await product.answerSeveral(['Lint', 'Smoke test']);
    await product.waitIdle();

    const requests = model.requests('main');
    expect(requests, '用户勾选多项后只向模型回传一次结果').toHaveLength(2);
    expect(requests[1]?.texts('tool').map((text) => JSON.parse(text) as unknown), '勾选的两项都交给模型，没勾的一项不出现').toEqual([{ answers: { [question]: 'Lint, Smoke test' } }]);
    await product.expectTool({ name: 'AskUserQuestion', target: question, status: 'done' });
    await product.expectReply('Two checks will run.');
  },
);
