import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

const FILES = { 'src/alpha.ts': 'export const alpha = 1;\n', 'src/beta.ts': 'export const beta = 2;\n', 'notes.md': '# Notes\n' };

selfTest('mention', {
  positive: {
    'picks a file in a folder from the @ menu and sends it with the text': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Reviewed.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.mention('src/beta.ts', 'Review it carefully.');
        await product.waitIdle();
        await product.expectReply('Reviewed.');
        const sent = model.requests('main')[1]?.userTextsSinceReply.join('\n') ?? '';
        expect(sent).toContain('src/beta.ts');
        expect(sent).toContain('Review it carefully.');
        expect(sent).not.toContain('alpha.ts');
      },
    },
    'picks a file at the top of the workspace': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('Summarized.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.mention('notes.md', 'Summarize it.');
        await product.waitIdle();
        await product.expectReply('Summarized.');
        const sent = model.requests('main')[1]?.userTextsSinceReply.join('\n') ?? '';
        expect(sent).toContain('notes.md');
        expect(sent).toContain('Summarize it.');
      },
    },
  },
  negative: {
    'refuses a path that is not a file inside the workspace, and a text the product would read as a command': {
      workspace: FILES,
      run: async ({ product, model }) => {
        await expect(product.mention('/etc/hosts', 'Read it.')).rejects.toThrow('relative');
        await expect(product.mention('src/', 'Read it.')).rejects.toThrow('relative');
        await expect(product.mention('src/../notes.md', 'Read it.')).rejects.toThrow('relative');
        await expect(product.mention('notes.md', '/help')).rejects.toThrow('cannot take a prompt that starts with');
        model.script(say('Still here.'));
        await product.send('Are you still there?');
        await product.waitIdle();
        await product.expectReply('Still here.');
      },
    },
    'fails for a file that is not in the workspace': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
        await expect(product.mention('src/gamma.ts', 'Review it.')).rejects.toThrow(
          /^mention\(\) (?:found no file "src\/gamma\.ts" in the workspace|typed @gamma\.ts, but the @ menu does not offer "src\/gamma\.ts" once\.)/,
        );
        expect(model.requests('main')).toHaveLength(1);
      },
    },
    'refuses to mention before a message was sent since the terminal UI started': selfTestCase(
      {
        onlyOn: ['tui'],
        reason: 'Only the terminal UI closes an @ menu opened right after start-up, when it finishes loading skills and plugin commands.',
        workspace: FILES,
      },
      async ({ product, model }) => {
        await expect(product.mention('notes.md', 'Summarize it.')).rejects.toThrow('needs a message sent since the CLI started');
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
      },
    ),
    'refuses to mention while a turn is still running': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(held('reply', say('First answer.')));
        await product.send('Answer slowly.');
        await model.hold('reply').reached();
        await expect(product.mention('notes.md', 'Summarize it.')).rejects.toThrow('needs an idle product');
        model.hold('reply').release();
        await product.waitIdle();
        await product.expectReply('First answer.');
      },
    },
  },
});
