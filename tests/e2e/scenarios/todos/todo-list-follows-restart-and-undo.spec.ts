import { say, todoList } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const FINISH = 'Finish the release.';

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

scenario(
  'keeps the to-do list across a restart, takes back the list of a turn the user undoes, and follows the turn sent again',
  { except: { acp: 'An editor cannot undo a turn over ACP, and kimi acp does not send the plan again when an editor reopens a session.' } },
  async ({ product, model }) => {
    model.script(todoList([...HALFWAY]), say('Two steps left.'), todoList([...FINISHED]), say('The release is out.'), todoList([...FINISHED]), say('The release is out again.'));

    await product.send('Ship the release in three steps.');
    await product.waitIdle();
    await product.expectReply('Two steps left.');
    await product.expectTodos(HALFWAY);

    await product.restart();
    await product.expectTodos(HALFWAY);

    await product.send(FINISH);
    await product.waitIdle();
    await product.expectReply('The release is out.');
    await product.expectTodos(FINISHED);

    await product.undo();
    await product.expectComposer(FINISH);
    await product.expectTodos(HALFWAY);

    model.expectCacheBreak('undo rewrites the history', { at: 'history', keepsBefore: FINISH });
    await product.submit(FINISH);
    await product.waitIdle();
    await product.expectReply('The release is out again.');
    await product.expectTodos(FINISHED);
    expect(model.requests('main'), '撤销并重发待办后各次更新只回传一次结果').toHaveLength(6);
  },
);
