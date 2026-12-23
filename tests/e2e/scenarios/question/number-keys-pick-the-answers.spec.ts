import { askUserQuestion, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'answers questions with the number keys and Enter, both for a single choice and for several',
  {
    except: { tui: 'answer() and answerSeveral() already press these keys on the terminal UI.', acp: 'The editor owns the keyboard.' },
  },
  async ({ product, model }) => {
    const single = 'Which database should it use?';
    const several = 'Which checks should run?';
    model.script(
      askUserQuestion({ questions: [{ question: single, header: 'Database', options: [{ label: 'SQLite' }, { label: 'Postgres' }] }] }),
      askUserQuestion({ questions: [{ question: several, header: 'Checks', options: [{ label: 'Lint' }, { label: 'Unit tests' }, { label: 'Smoke test' }], multi_select: true }] }),
      say('All set.'),
    );

    await product.send('Set up the project.');
    await product.answerByKey(['Postgres']);
    await product.answerByKey(['Lint', 'Smoke test']);
    await product.waitIdle();

    await product.expectReply('All set.');
    const answers = model.requests('main').slice(1).map((request) => JSON.parse(request.texts('tool').at(-1) ?? '{}') as unknown);
    expect(answers, '按键选中的选项原样交给模型').toEqual([{ answers: { [single]: 'Postgres' } }, { answers: { [several]: 'Lint, Smoke test' } }]);
  },
);
