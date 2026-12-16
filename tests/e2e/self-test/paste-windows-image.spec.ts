import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, solidPng } from '../support/scenario';

const sample = {
  workspace: { 'clip.png': solidPng(13, 8, [32, 150, 20, 255]) },
  windowsClipboard: 'clip.png',
  provider: { capabilities: ['image_in'] },
} as const;

selfTest('pasteWindowsImage', {
  positive: {
    'sends the image with the typed question': {
      ...sample,
      run: async ({ product, model }) => {
        model.script(say('One image.'));
        await product.pasteWindowsImage('How many images?', 13, 8);
        await product.waitIdle();
        await product.expectReply('One image.');
        const messages = model.requests('main')[0]!.view.messages;
        expect(messages.filter(m => m.role === 'user').flatMap(m => m.parts.filter(part => part.type === 'image'))).toHaveLength(1);
      },
    },
  },
  negative: {
    'refuses to paste during an active response': {
      ...sample,
      run: async ({ product, model }) => {
        model.script(held('writing', say('Finishing the note.')));
        await product.send('Write a note.');
        await model.hold('writing').reached();
        await expect(product.pasteWindowsImage('Inspect the image.', 13, 8)).rejects.toThrow('needs an idle product');
        model.hold('writing').release();
        await product.waitIdle();
        await product.expectReply('Finishing the note.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
