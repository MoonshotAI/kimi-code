import { say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, selfTest, solidPng } from '../support/scenario';

const NOTES = 'Release checklist: bump the version, then tag.\n';
const FILES = { 'shot.png': solidPng(8, 8), 'notes.txt': NOTES };

function userImages(request: ModelRequest | undefined): number {
  return (request?.view.messages ?? []).filter((message) => message.role === 'user').flatMap((message) => message.parts).filter((part) => part.type === 'image').length;
}

const SEES_IMAGES = { capabilities: ['image_in'] } as const;

selfTest('sendAttachment', {
  positive: {
    'delivers the prompt and an attached image to the model': {
      workspace: FILES,
      provider: SEES_IMAGES,
      run: async ({ product, model }) => {
        model.script(say('A red square.'));
        await product.sendAttachment('What is in this picture?', 'shot.png');
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests).toHaveLength(1);
        expect(requests[0]?.firstUserText).toContain('What is in this picture?');
        expect(userImages(requests[0])).toBe(1);
        await product.expectReply('A red square.');
      },
    },
    'delivers the prompt and an attached text file to the model': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say('Bump, then tag.'));
        await product.sendAttachment('Summarize the notes.', 'notes.txt');
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests).toHaveLength(1);
        expect(requests[0]?.firstUserText).toContain('Summarize the notes.');
        expect(requests[0]?.firstUserText).toContain('notes.txt');
        expect(userImages(requests[0])).toBe(0);
        await product.expectReply('Bump, then tag.');
      },
    },
  },
  negative: {
    'refuses a file the workspace does not have': {
      workspace: FILES,
      provider: SEES_IMAGES,
      run: async ({ product, model }) => {
        await expect(product.sendAttachment('Look at this.', 'missing.png')).rejects.toThrow('found no "missing.png" to attach');
        model.script(say('A red square.'));
        await product.sendAttachment('What is in this picture?', 'shot.png');
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(1);
        await product.expectReply('A red square.');
      },
    },
    'refuses a path that does not name one file inside the workspace': {
      workspace: FILES,
      run: async ({ product, model }) => {
        await expect(product.sendAttachment('Look at this.', '/etc/hosts')).rejects.toThrow('must be relative and stay inside the workspace');
        await expect(product.sendAttachment('Look at this.', '../outside.png')).rejects.toThrow('must be relative and stay inside the workspace');
        await expect(product.sendAttachment('Look at this.', 'shots/')).rejects.toThrow('takes a file as a normalized path');
        await expect(product.sendAttachment('Look at this.', 'my shot.png')).rejects.toThrow('takes a file as a normalized path');
        await expect(product.sendAttachment('/help', 'shot.png')).rejects.toThrow('cannot take a prompt that starts with');
        model.script(say('Bump, then tag.'));
        await product.sendAttachment('Summarize the notes.', 'notes.txt');
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(1);
        await product.expectReply('Bump, then tag.');
      },
    },
  },
});
