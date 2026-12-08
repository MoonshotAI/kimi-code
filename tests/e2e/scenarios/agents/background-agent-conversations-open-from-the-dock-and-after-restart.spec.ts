import { agent, batch, held, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'lists each background sub agent with its own state, opens the conversation of the one that finished with only its reply, and still opens a sub agent conversation from the conversation after a restart',
  { onlyOn: ['desktop', 'web'], reason: 'Only Desktop and Web show background agents above the message input and open a sub agent conversation in the detail panel.' },
  async ({ product, model }) => {
    const audit = { prompt: 'Audit the workspace files and record the result', description: 'Audit files' };
    const lint = { prompt: 'Lint the workspace sources and report findings', description: 'Lint sources' };
    model.script(
      batch(agent({ ...audit, run_in_background: true }), agent({ ...lint, run_in_background: true })),
      say('Started two helpers.'),
      say('The lint helper reported no findings.'),
      say('Both helpers are done.'),
      say('You are welcome.'),
    );
    model.scriptFor(audit.prompt, held('audit working', say('Audit report: nothing to fix.')));
    model.scriptFor(lint.prompt, held('lint working', say('Lint report: no findings.')));

    await product.send('Audit the workspace and lint it with two helpers.');
    await product.expectReply('Started two helpers.');
    await model.hold('audit working').reached();
    await model.hold('lint working').reached();
    await product.expectSubagents([
      { description: audit.description, status: 'running' },
      { description: lint.description, status: 'running' },
    ]);

    model.hold('lint working').release();
    await product.expectReply('The lint helper reported no findings.');
    await product.expectSubagents([
      { description: audit.description, status: 'running' },
      { description: lint.description, status: 'done' },
    ]);
    await product.expectSubagentConversation(lint.description, { from: 'dock', replies: ['Lint report: no findings.'] });

    model.hold('audit working').release();
    await product.expectReply('Both helpers are done.');
    await product.restart();
    await product.expectReply('Both helpers are done.');
    await product.expectSubagents([]);
    await product.expectSubagentConversation(audit.description, { from: 'history', replies: ['Audit report: nothing to fix.'] });

    await product.send('Thanks.');
    await product.expectReply('You are welcome.');
  },
);
