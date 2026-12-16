import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('sendTreeFile', {
  positive: {
    'sends a file reference and the typed question in one message': {
      workspace: { 'maps/day.txt': 'Walk to the gate' },
      run: async ({ product, model }) => {
        model.script(say('Ready.'), say('The route is short.'));
        await product.send('Plan a walk');
        await product.waitIdle();
        await product.previewTreeFile('maps/day.txt', 'Walk to the gate');
        await product.sendTreeFile('maps/day.txt', 'Is it far?');
        await product.waitIdle();
        await product.expectReply('The route is short.');
        const sent = model.requests('main')[1]?.userTextsSinceReply.join('\n');
        expect(sent).toContain('maps/day.txt');
        expect(sent).toContain('Is it far?');
      },
    },
  },
  negative: {
    'rejects an unselected sibling and leaves the input empty': {
      workspace: { 'sun.txt': 'Morning walk', 'moon.txt': 'Evening walk' },
      run: async ({ product, model }) => {
        model.script(say('Pick one.'));
        await product.send('Plan a walk');
        await product.waitIdle();
        await product.previewTreeFile('sun.txt', 'Morning walk');
        await expect(product.sendTreeFile('moon.txt', 'What time?')).rejects.toThrow('needs moon.txt selected');
        await product.expectComposer('');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
