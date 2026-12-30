import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('writeMemoryNote', {
  positive: {
    'adds a note, then changes it, and the model is told about the note': {
      run: async ({ product, model }) => {
        await product.startProject('Atlas Reader');
        await product.writeMemoryNote('releases.md', 'Releases go out on Fridays.');
        await product.writeMemoryNote('releases.md', 'Releases go out on Mondays.');
        model.script(say('There is a note about it.'));
        await product.send('When do releases go out?');
        await product.expectReply('There is a note about it.');
        expect(model.requests('main')[0]?.rawBody).toContain('releases.md');
      },
    },
  },
  negative: {
    'fails when no project is open': {
      run: async ({ product }) => {
        await expect(product.writeMemoryNote('MEMORY.md', 'Lost.')).rejects.toThrow('needs an open project');
        await product.expectProjects([]);
      },
    },
  },
});
