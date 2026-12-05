import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'sends the workspace file the user picks from the @ menu to the model with the prompt, and keeps the reference in the conversation after a restart',
  { workspace: { 'src/alpha.ts': 'export const alpha = 1;\n', 'src/beta.ts': 'export const beta = 2;\n', 'docs/guide.md': '# Guide\n' } },
  async ({ product, model }) => {
    const question = 'What does this file export?';
    model.script(say('Workspace opened.'), say('It exports beta.'), say('You asked about src/beta.ts.'));

    await product.send('Open the workspace.');
    await product.waitIdle();
    await product.mention('src/beta.ts', question);
    await product.waitIdle();
    await product.expectReply('It exports beta.');
    const sent = model.requests('main')[1]?.userTextsSinceReply.join('\n') ?? '';
    expect(sent).toContain('src/beta.ts');
    expect(sent).toContain(question);
    expect(sent).not.toContain('alpha.ts');

    await product.restart();
    await product.send('Which file did I ask about?');
    await product.waitIdle();
    await product.expectReply('You asked about src/beta.ts.');
    const requests = model.requests('main');
    expect(requests).toHaveLength(3);
    expect(requests[2]?.texts('user').filter((text) => text.includes('src/beta.ts'))).toHaveLength(1);
  },
);
