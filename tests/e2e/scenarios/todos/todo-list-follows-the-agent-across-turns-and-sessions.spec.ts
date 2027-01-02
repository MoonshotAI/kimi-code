import { held, say, todoList } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const STARTED = [
  { title: 'Draft the notes', status: 'in_progress' },
  { title: 'Tag the release', status: 'pending' },
  { title: 'Publish the build', status: 'pending' },
] as const;

const HALFWAY = [
  { title: 'Draft the notes', status: 'done' },
  { title: 'Tag the release', status: 'in_progress' },
  { title: 'Publish the build', status: 'pending' },
] as const;

const FINISHED = [
  { title: 'Draft the notes', status: 'done' },
  { title: 'Tag the release', status: 'done' },
  { title: 'Publish the build', status: 'done' },
] as const;

scenario('shows the to-do list the agent keeps while a turn runs and after it, follows it into the next turn, and starts a new session without it', {}, async ({ product, model }) => {
  model.script(todoList([...STARTED]), held('halfway', todoList([...HALFWAY])), say('Two steps left.'), todoList([...FINISHED]), say('The release is out.'));

  await product.send('Ship the release in three steps.');
  await model.hold('halfway').reached();
  await product.expectTodos(STARTED);
  model.hold('halfway').release();
  await product.waitIdle();
  await product.expectReply('Two steps left.');
  await product.expectTodos(HALFWAY);

  await product.send('Finish the release.');
  await product.waitIdle();
  await product.expectReply('The release is out.');
  await product.expectTodos(FINISHED);

  const requests = model.requests('main');
  expect(requests, '三次待办更新各回传一次结果，无额外请求').toHaveLength(5);
  expect(requests[1]?.texts('tool').join('\n'), '首次更新后模型获知起草说明正在进行').toContain('[in_progress] Draft the notes');
  expect(requests[2]?.texts('tool').join('\n'), '同一轮更新后模型获知标记发布正在进行').toContain('[in_progress] Tag the release');
  expect(requests[4]?.texts('tool').join('\n'), '完成后模型获知发布构建已完成').toContain('[done] Publish the build');

  await product.newSession();
  await product.expectTodos([]);
});
