import { agent, bash, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the message in the input while a background agent asks for approval, after an approval and after a rejection',
  { except: { acp: 'The editor owns the input box; the protocol does not carry an unsent message.' } },
  async ({ product, model, workspace }) => {
    const helper = { description: 'Write the notes', prompt: 'Write one.txt, then two.txt.' };
    const first = 'echo one > one.txt';
    const second = 'echo two > two.txt';
    const draft = 'Then list the open questions';
    model.script(agent({ ...helper, run_in_background: true }), say('Started the notes.'), say('A first answer.'), held('told', say('The notes are written.')), say('Two questions are open.'));
    model.scriptFor(
      helper.prompt,
      held('first', bash({ command: first, description: 'Write one.txt' })),
      held('second', bash({ command: second, description: 'Write two.txt' })),
      held('done', say('Wrote one.txt only.')),
    );

    await product.send('Write the notes with a helper.');
    await model.hold('first').reached();
    await product.waitIdle();
    await product.send(draft);
    await product.waitIdle();
    await product.undo();
    await product.expectComposer(draft);

    model.hold('first').release();
    await product.expectApproval({ name: 'Bash', target: first, from: helper.description });
    await product.approve();
    await model.hold('second').reached();
    await product.expectComposer(draft);
    await workspace.expectFile('one.txt', 'one\n');

    model.hold('second').release();
    await product.expectApproval({ name: 'Bash', target: second, from: helper.description });
    await product.reject();
    await model.hold('done').reached();
    await product.expectComposer(draft);
    await workspace.expectMissing('two.txt');

    model.expectCacheBreak('undo rewrites the history', { at: 'history', keepsBefore: draft });
    model.hold('done').release();
    await model.hold('told').reached();
    model.hold('told').release();
    await product.waitIdle();
    await product.expectComposer(draft);
    await product.submit(draft);
    await product.waitIdle();
    expect(model.requests('main').at(-1)?.userTextsSinceReply.at(-1), '批准和拒绝之后，发出去的仍是原来那句话').toBe(draft);
  },
);
