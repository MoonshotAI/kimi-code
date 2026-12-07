import { read, say, type StepFactory } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const MENTIONED = /(?:[A-Za-z]:)?\/[^\n"'`<>@]*?src\/beta\.ts|[^\s()[\]@`"'<>]*src\/beta\.ts/;

const readTheMentionedFile: StepFactory = (request) => read(MENTIONED.exec(request.userTextsSinceReply.join('\n'))?.[0] ?? 'the-mention-never-reached-the-model.ts');

scenario(
  'sends the workspace file the user picks from the @ menu to the model with the prompt, as a path that opens that file, and keeps the reference in the conversation after a restart',
  { workspace: { 'src/alpha.ts': 'export const alpha = 1;\n', 'src/beta.ts': 'export const beta = 2;\n', 'docs/guide.md': '# Guide\n' } },
  async ({ product, model }) => {
    const question = 'What does this file export?';
    model.script(say('Workspace opened.'), readTheMentionedFile, say('It exports beta.'), say('You asked about src/beta.ts.'));

    await product.send('Open the workspace.');
    await product.waitIdle();
    await product.mention('src/beta.ts', question);
    await product.waitIdle();
    await product.expectTool({ name: 'Read', target: 'src/beta.ts', status: 'done' });
    await product.expectReply('It exports beta.');
    const sent = model.requests('main')[1]?.userTextsSinceReply.join('\n') ?? '';
    expect(sent).toContain('src/beta.ts');
    expect(sent).toContain(question);
    expect(sent).not.toContain('alpha.ts');
    expect(model.requests('main')[2]?.texts('tool').join('\n')).toContain('export const beta = 2;');

    await product.restart();
    await product.send('Which file did I ask about?');
    await product.waitIdle();
    await product.expectReply('You asked about src/beta.ts.');
    const requests = model.requests('main');
    expect(requests).toHaveLength(4);
    expect(requests[3]?.texts('user').filter((text) => text.includes('src/beta.ts'))).toHaveLength(1);
  },
);
