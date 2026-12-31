import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const WORKSPACE = { 'notes.txt': 'Bring the blue folder.\n' };

selfTest('openSentAttachment', {
  positive: {
    'opens an attached file from the sent message': {
      workspace: WORKSPACE,
      run: async ({ product, model }) => {
        model.script(say('Noted.'));
        await product.attach('notes.txt', 'Keep this in mind.');
        await product.waitIdle();
        await product.openSentAttachment('notes.txt', 'Bring the blue folder.');
        await product.expectReply('Noted.');
      },
    },
  },
  negative: {
    'fails when no message has that attachment': {
      workspace: WORKSPACE,
      run: async ({ product, model }) => {
        model.script(say('Noted.'));
        await product.send('Remember notes.txt.');
        await product.waitIdle();
        await expect(product.openSentAttachment('notes.txt', 'Bring the blue folder.')).rejects.toThrow('needs one attachment');
        await product.expectReply('Noted.');
      },
    },
    'fails when the opened file does not show the line': {
      workspace: WORKSPACE,
      run: async ({ product, model }) => {
        model.script(say('Noted.'));
        await product.attach('notes.txt', 'Keep this in mind.');
        await product.waitIdle();
        await expect(product.openSentAttachment('notes.txt', 'Bring the red folder.')).rejects.toThrow('the opened attachment to show');
        await product.expectReply('Noted.');
      },
    },
  },
});
