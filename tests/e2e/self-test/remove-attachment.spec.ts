import { say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const RED = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const BLUE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC', 'base64');
const FILES = { 'shots/red.png': RED, 'shots/blue.png': BLUE };

function images(request: ModelRequest | undefined): readonly string[] {
  return (request?.view.messages ?? []).filter((message) => message.role === 'user').flatMap((message) => message.parts.flatMap((part) => (part.type === 'image' ? [part.url] : [])));
}

selfTest('removeAttachment', {
  positive: {
    'takes the only image out of the message input, so the next message goes without it': {
      workspace: FILES,
      provider: { capabilities: ['image_in'] },
      run: async ({ product, model }) => {
        model.script(say('No picture came.'));
        await product.addAttachment('shots/red.png');
        await product.removeAttachment('shots/red.png');
        await product.send('Did a picture come with this?');
        await product.waitIdle();
        await product.expectReply('No picture came.');
        expect(images(model.requests('main')[0])).toEqual([]);
      },
    },
  },
  negative: {
    'fails for an image that is not in the message input, also after it was taken away once': {
      workspace: FILES,
      provider: { capabilities: ['image_in'] },
      run: async ({ product, model }) => {
        await expect(product.removeAttachment('shots/red.png')).rejects.toThrow('needs "red.png" in the message input once, but found it 0 times');
        await product.addAttachment('shots/blue.png');
        await expect(product.removeAttachment('shots/red.png')).rejects.toThrow('needs "red.png" in the message input once, but found it 0 times');
        await product.removeAttachment('shots/blue.png');
        await expect(product.removeAttachment('shots/blue.png')).rejects.toThrow('needs "blue.png" in the message input once, but found it 0 times');
        model.script(say('No picture came.'));
        await product.send('Did a picture come with this?');
        await product.waitIdle();
        await product.expectReply('No picture came.');
        expect(images(model.requests('main')[0])).toEqual([]);
      },
    },
    'refuses a file that is not an image': {
      workspace: { ...FILES, 'notes.txt': 'Release checklist.\n' },
      run: async ({ product, model }) => {
        await expect(product.removeAttachment('notes.txt')).rejects.toThrow('an image file');
        model.script(say('Still here.'));
        await product.send('Are you still there?');
        await product.waitIdle();
        await product.expectReply('Still here.');
      },
    },
  },
});
