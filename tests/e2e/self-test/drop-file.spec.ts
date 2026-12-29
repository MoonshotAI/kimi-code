import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';


selfTest('dropFile', {
  positive: {
    'drops a file into the message input and sends it with the text': {
      workspace: { 'notes.txt': 'Bump the version.\n' },
      run: async ({ product, model }) => {
        model.script(say('Checked.'));
        await product.dropFile('notes.txt', 'Check these notes.');
        await product.waitIdle();
        await product.expectReply('Checked.');
        const sent = model.requests('main')[0]?.userTextsSinceReply.join('\n') ?? '';
        expect(sent).toContain('notes.txt');
        expect(sent).toContain('Check these notes.');
      },
    },
  },
  negative: {
    'fails for a file that is not there and sends nothing': {
      workspace: { 'notes.txt': 'Bump the version.\n' },
      run: async ({ product, model }) => {
        model.script(say('Hello.'));
        await expect(product.dropFile('gone.txt', 'Check this.')).rejects.toThrow('found no file "gone.txt"');
        await product.send('Hello.');
        await product.waitIdle();
        await product.expectReply('Hello.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
