import { say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, selfTest, solidPng } from '../support/scenario';

const FILES = { 'shot.png': solidPng(8, 8), 'notes.txt': 'Not a picture.\n' };

function userImages(request: ModelRequest | undefined): number {
  return (request?.view.messages ?? []).filter((message) => message.role === 'user').flatMap((message) => message.parts).filter((part) => part.type === 'image').length;
}

const SEES_IMAGES = { capabilities: ['image_in'] } as const;

selfTest('sendPastedImage', {
  positive: {
    'delivers the prompt and the pasted image to the model': {
      workspace: FILES,
      provider: SEES_IMAGES,
      run: async ({ product, model }) => {
        model.script(say('A red square.'));
        await product.sendPastedImage('What is in this picture?', 'shot.png');
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests).toHaveLength(1);
        expect(requests[0]?.firstUserText).toContain('What is in this picture?');
        expect(userImages(requests[0])).toBe(1);
        await product.expectReply('A red square.');
      },
    },
  },
  negative: {
    'refuses a file that is not an image or is not in the workspace': {
      workspace: FILES,
      provider: SEES_IMAGES,
      run: async ({ product, model }) => {
        await expect(product.sendPastedImage('Look at this.', 'notes.txt')).rejects.toThrow('pastes an image file');
        await expect(product.sendPastedImage('Look at this.', '../outside.png')).rejects.toThrow('must be relative and stay inside the workspace');
        await expect(product.sendPastedImage('Look at this.', 'missing.png')).rejects.toThrow('found no "missing.png" to copy');
        model.script(say('A red square.'));
        await product.sendPastedImage('What is in this picture?', 'shot.png');
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(1);
        await product.expectReply('A red square.');
      },
    },
  },
});
