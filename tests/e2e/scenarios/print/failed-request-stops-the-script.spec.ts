import { httpError, say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'when the provider refuses the request, the next step of the script does not run and the reason is on the terminal',
  { onlyOn: ['print'], reason: 'Only kimi -p tells a script by its exit code whether it worked.', workspace: { 'notes.txt': 'draft\n' } },
  async ({ product, model, workspace }) => {
    model.script(httpError(401, { message: 'The API key was revoked.' }), say('Final notes.'));

    await product.typeCommand("kimi -p 'Finish the notes.' > answer.txt && cp answer.txt notes.txt && echo published");
    await product.expectExitCode(1);
    await product.expectOnTerminal('The API key was revoked.');
    await product.expectNotOnTerminal('published');
    await workspace.expectFile('answer.txt', '');

    await product.typeCommand("kimi -p 'Finish the notes.' > answer.txt && cp answer.txt notes.txt && echo published");
    await product.expectExitCode(0);
    await product.expectOnTerminal('published');
    await workspace.expectFile('answer.txt', '• Final notes.\n\n');
    await workspace.expectFile('notes.txt', '• Final notes.\n\n');
  },
);
