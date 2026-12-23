import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('reopenFilesPanel', {
  positive: {
    'brings back the selected preview when the user opens the panel again': {
      workspace: { 'ticket.txt': 'Platform five' },
      run: async ({ product, model }) => {
        model.script(say('Looking at the timetable.'));
        await product.send('Plan the departure');
        await product.waitIdle();
        await product.previewTreeFile('ticket.txt', 'Platform five');
        await product.reopenFilesPanel('Platform five');
      },
    },
  },
  negative: {
    'refuses to restore a file when no Files panel is open': {
      run: async ({ product, model }) => {
        model.script(say('No luggage.'));
        await product.send('What should I bring?');
        await product.waitIdle();
        await expect(product.reopenFilesPanel('No luggage.')).rejects.toThrow('needs an open Files panel');
        await product.expectReply('No luggage.');
      },
    },
  },
});
