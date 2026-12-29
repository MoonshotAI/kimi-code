import { held, say, todoList } from '@moonshot-ai/testkit/model';

import { expect, observedMismatch, selfTest } from '../support/scenario';

const STARTED = [
  { title: 'Read the spec', status: 'in_progress' },
  { title: 'Write the code', status: 'pending' },
  { title: 'Run the tests', status: 'pending' },
] as const;

const HALFWAY = [
  { title: 'Read the spec', status: 'done' },
  { title: 'Write the code', status: 'in_progress' },
  { title: 'Run the tests', status: 'pending' },
] as const;

selfTest('expectTodos', {
  positive: {
    'sees no list before the agent sets one, each list it sets while the turn runs and after, and no list in a new session': {
      run: async ({ product, model }) => {
        model.script(todoList([...STARTED]), held('halfway', todoList([...HALFWAY])), say('Two steps left.'));
        await product.expectTodos([]);
        await product.send('Plan the release.');
        await model.hold('halfway').reached();
        await product.expectTodos(STARTED);
        model.hold('halfway').release();
        await product.waitIdle();
        await product.expectReply('Two steps left.');
        await product.expectTodos(HALFWAY);
        await product.newSession();
        await product.expectTodos([]);
        expect(model.requests('main')).toHaveLength(3);
      },
    },
  },
  negative: {
    'fails for a done count, a title or a list that does not match, and for lists it cannot read whole': {
      run: async ({ product, model }) => {
        await expect(product.expectTodos([...HALFWAY, { title: 'Ship it', status: 'pending' }])).rejects.toThrow('expectTodos() reads at most 3 items');
        await expect(product.expectTodos([HALFWAY[0], HALFWAY[0]])).rejects.toThrow('expectTodos() needs distinct titles');
        await expect(product.expectTodos([{ title: ' Read the spec', status: 'pending' }])).rejects.toThrow('expectTodos() takes each title as one line of printable ASCII');
        await expect(product.expectTodos([{ title: 'Read the spec', status: 'in_progress' }])).rejects.toThrow('expectTodos() wanted the to-do list "Read the spec" in_progress, but');
        model.script(todoList([...HALFWAY]), say('One step done.'));
        await product.send('Plan the release.');
        await product.waitIdle();
        await product.expectReply('One step done.');
        await expect(product.expectTodos([HALFWAY[0], { title: 'Write the code', status: 'done' }, HALFWAY[2]])).rejects.toThrow(
          'expectTodos() wanted the to-do list "Read the spec" done, "Write the code" done, "Run the tests" pending, but',
        );
        await expect(
          product.expectTodos([HALFWAY[0], HALFWAY[1], { title: 'Ship it', status: 'pending' }], { against: HALFWAY }),
        ).rejects.toMatchObject(observedMismatch('expectTodos() wanted the to-do list "Read the spec" done, "Write the code" in_progress, "Ship it" pending, but'));
        await expect(product.expectTodos([])).rejects.toThrow('expectTodos() wanted no to-do list, but');
        await product.expectTodos(HALFWAY);
        expect(model.requests('main')).toHaveLength(2);
      },
    },
  },
});
