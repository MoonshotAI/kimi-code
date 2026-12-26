import { say, type RequestFacts } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const FILES = ['api', 'web', 'docs'];

scenario(
  'three reviews started side by side in one folder each answer their own question and all exit with 0',
  { onlyOn: ['print'], reason: 'Only kimi -p is started several times at once from one command line.' },
  async ({ product, model, workspace }) => {
    const answer = (request: RequestFacts) => say(`Reviewed ${FILES.find((name) => request.userTextsSinceReply.join('\n').includes(`Review ${name}.`)) ?? 'nothing'}.`);
    model.script(...FILES.map(() => answer));

    const runs = FILES.map((name) => `kimi -p 'Review ${name}.' > ${name}.txt & ${name}=$!`).join('; ');
    await product.typeCommand(`${runs}; ${FILES.map((name) => `wait $${name}; echo ${name} ended with $?`).join('; ')}`, { newSessions: FILES.length });
    await product.expectExitCode(0);

    for (const name of FILES) {
      await product.expectOnTerminal(`${name} ended with 0`);
      await workspace.expectFile(`${name}.txt`, `• Reviewed ${name}.\n\n`);
    }
  },
);
