import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

const FILES = {
  'src/beta.ts': 'export const beta = 2;\n',
  'src/alpha.ts': 'export const alpha = 1;\n',
  'notes.md': '# Notes\n',
};

selfTest('sendMention', {
  positive: {
    'delivers the prompt and the path of the file picked from the mention menu to the model': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say('Seen.'));
        await product.sendMention('Look at', 'src/beta.ts');
        await product.waitIdle();
        const texts = model.requests('main').map((request) => request.firstUserText);
        expect(texts).toHaveLength(1);
        expect(texts[0]).toContain('Look at');
        expect(texts[0]).toContain('src/beta.ts');
        expect(texts[0]).not.toContain('alpha');
        await product.expectReply('Seen.');
      },
    },
    'mentions a file at the top of the workspace': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say('Read the notes.'));
        await product.sendMention('Summarize', 'notes.md');
        await product.waitIdle();
        const texts = model.requests('main').map((request) => request.firstUserText);
        expect(texts).toHaveLength(1);
        expect(texts[0]).toContain('Summarize');
        expect(texts[0]).toContain('notes.md');
        expect(texts[0]).not.toContain('beta');
        await product.expectReply('Read the notes.');
      },
    },
  },
  negative: {
    'refuses a file the mention menu does not offer and leaves the typed text unsent': selfTestCase(
      { workspace: FILES, except: { acp: 'An editor attaches only a file the user picked, so an ACP prompt never holds typed text that names a missing file.' } },
      async ({ product, model }) => {
        await expect(product.sendMention('Look at', 'src/missing.ts')).rejects.toThrow('found no "src/missing.ts" to mention');
        await product.expectComposer('Look at @missing.ts');
        expect(model.requests('main')).toHaveLength(0);
      },
    ),
    'refuses to link a file the workspace does not have': selfTestCase(
      { workspace: FILES, onlyOn: ['acp'], reason: 'Only an editor builds the link itself; the other surfaces can only pick from the mention menu, which the case above covers.' },
      async ({ product, model }) => {
        await expect(product.sendMention('Look at', 'src/missing.ts')).rejects.toThrow('found no "src/missing.ts" to mention');
        model.script(say('Seen.'));
        await product.sendMention('Look at', 'src/beta.ts');
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(1);
        await product.expectReply('Seen.');
      },
    ),
    'refuses a path that does not name one file inside the workspace': {
      workspace: FILES,
      run: async ({ product, model }) => {
        await expect(product.sendMention('Look at', '/etc/hosts')).rejects.toThrow('must be relative and stay inside the workspace');
        await expect(product.sendMention('Look at', '../outside.ts')).rejects.toThrow('must be relative and stay inside the workspace');
        await expect(product.sendMention('Look at', 'src/')).rejects.toThrow('takes a file as a normalized path');
        await expect(product.sendMention('Look at', 'my notes.md')).rejects.toThrow('takes a file as a normalized path');
        await expect(product.sendMention('/help', 'notes.md')).rejects.toThrow('cannot take a prompt that starts with');
        model.script(say('Read the notes.'));
        await product.sendMention('Summarize', 'notes.md');
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(1);
        await product.expectReply('Read the notes.');
      },
    },
  },
});
