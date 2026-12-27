import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, solidPng } from '../support/scenario';

const SETUP = {
  workspace: { 'shot.png': solidPng(8, 8) },
  windowsClipboard: 'shot.png',
  provider: { capabilities: ['image_in'] },
} as const;

selfTest('queueImage', {
  positive: {
    'holds the pasted image while the turn runs, then sends it as the next turn': {
      ...SETUP,
      run: async ({ product, model }) => {
        model.script(held('drafting', say(['Drafting the ', 'page now.']), 1), say('A red square.'));
        await product.send('Draft the page.');
        await model.hold('drafting').reached();
        await product.queueImage('shot.png', 'Use this picture.');
        expect(model.requests('main')).toHaveLength(1);
        model.hold('drafting').release();
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests.map((request) => request.state)).toEqual(['finished', 'finished']);
        const parts = requests[1]!.view.messages.filter((message) => message.role === 'user').flatMap((message) => message.parts);
        expect(parts.filter((part) => part.type === 'image')).toHaveLength(1);
        await product.expectReply('A red square.');
      },
    },
  },
  negative: {
    'fails when no turn runs': {
      ...SETUP,
      run: async ({ product, model }) => {
        model.script(say('Nothing runs now.'));
        await product.send('Say one line.');
        await product.waitIdle();
        await expect(product.queueImage('shot.png', 'Use this picture.')).rejects.toThrow('queueImage()');
        expect(model.requests('main')).toHaveLength(1);
        await product.expectReply('Nothing runs now.');
      },
    },
  },
});
