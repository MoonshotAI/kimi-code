import { askUserQuestion, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario('still shows a question the user answered after the user restarts the product', {}, async ({ product, model }) => {
  const question = 'Which database should we use?';
  model.script(
    askUserQuestion({ questions: [{ question, header: 'Database', options: [{ label: 'Postgres' }, { label: 'SQLite' }], multi_select: false }] }),
    say('Setting up the file database.'),
    say('You chose SQLite.'),
  );

  await product.send('Help me choose a database.');
  await product.answer('SQLite');
  await product.waitIdle();
  await product.expectTool({ name: 'AskUserQuestion', target: question, status: 'done' });

  await product.restart();
  await product.expectTool({ name: 'AskUserQuestion', target: question, status: 'done' });
  await product.expectReply('Setting up the file database.');
  expect(model.requests('main'), '重启后保留已回答的问题，不重发模型请求').toHaveLength(2);

  await product.send('Which database did I choose?');
  await product.waitIdle();
  await product.expectReply('You chose SQLite.');
  expect(model.requests('main'), '重启后的追问只增加一次模型请求').toHaveLength(3);
});
