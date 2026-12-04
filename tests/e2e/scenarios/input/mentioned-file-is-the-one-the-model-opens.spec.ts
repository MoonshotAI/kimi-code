import { read, say, type StepFactory } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const BETA = 'export const beta = 2;\n';
const ALPHA = 'export const alpha = 1;\n';
const MENTIONED = /[^\s()[\]@`"'<>]*src\/beta\.ts/;

const readTheMentionedFile: StepFactory = (request) => {
  const mentioned = MENTIONED.exec(request.userTextsSinceReply.join('\n'))?.[0];
  return read(mentioned ?? 'the-mention-never-reached-the-model.ts');
};

scenario(
  'gives the model a path for the file the user picked with @ that opens that file, not a file next to it',
  { workspace: { 'src/beta.ts': BETA, 'src/alpha.ts': ALPHA } },
  async ({ product, model, workspace }) => {
    const prompt = 'What does this file export?';
    model.script(readTheMentionedFile, say('It exports beta, which is 2.'));

    await product.sendMention(prompt, 'src/beta.ts');
    await product.waitIdle();

    const requests = model.requests('main');
    expect(requests).toHaveLength(2);
    expect(requests[0]?.firstUserText).toContain(prompt);
    expect(requests[0]?.firstUserText).toMatch(MENTIONED);
    expect(requests[0]?.firstUserText).not.toContain('alpha');
    expect(requests[1]?.texts('tool').join('\n')).toContain('export const beta = 2;');
    expect(requests[1]?.texts('tool').join('\n')).not.toContain('alpha');
    await product.expectTool({ name: 'Read', target: 'src/beta.ts', status: 'done' });
    await product.expectReply('It exports beta, which is 2.');
    await workspace.expectFile('src/beta.ts', BETA);
  },
);
