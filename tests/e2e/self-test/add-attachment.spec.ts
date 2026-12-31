import { held, say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, mp4Video, selfTest } from '../support/scenario';

const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const FILES = { 'shots/dot.png': DOT, 'notes.txt': 'Release checklist: bump the version.\n' };

function images(request: ModelRequest | undefined): readonly string[] {
  return (request?.view.messages ?? []).filter((message) => message.role === 'user').flatMap((message) => message.parts.flatMap((part) => (part.type === 'image' ? [part.url] : [])));
}

selfTest('addAttachment', {
  positive: {
    'adds an image to the message input without sending it, and the next message takes it along': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say('A single dot.'));
        await product.addAttachment('shots/dot.png');
        expect(model.requests('main')).toHaveLength(0);
        await product.send('What is in this picture?');
        await product.waitIdle();
        await product.expectReply('A single dot.');
        const [request] = model.requests('main');
        expect(request?.userTextsSinceReply.join('\n')).toContain('What is in this picture?');
        expect(images(request)).toHaveLength(1);
      },
    },
    'adds a video and an image to the same message': {
      workspace: { ...FILES, 'shots/clip.mp4': mp4Video(5) },
      run: async ({ product, model }) => {
        model.script(say('A clip and a dot.'));
        await product.addAttachment('shots/clip.mp4');
        await product.addAttachment('shots/dot.png');
        await product.send('What is in these files?');
        await product.waitIdle();
        await product.expectReply('A clip and a dot.');
        expect(model.uploads().map(({ filename }) => filename)).toEqual(['clip.mp4', 'dot.png']);
      },
    },
  },
  negative: {
    'refuses a file that is neither an image nor a video, and a path that is not inside the workspace': {
      workspace: FILES,
      run: async ({ product, model }) => {
        await expect(product.addAttachment('notes.txt')).rejects.toThrow('an image file');
        await expect(product.addAttachment('/tmp/dot.png')).rejects.toThrow('relative');
        model.script(say('Still here.'));
        await product.send('Are you still there?');
        await product.waitIdle();
        await product.expectReply('Still here.');
        expect(images(model.requests('main')[0])).toEqual([]);
      },
    },
    'fails for an image that is not in the workspace, and for one already in the message input': {
      workspace: FILES,
      run: async ({ product, model }) => {
        await expect(product.addAttachment('shots/missing.png')).rejects.toThrow('found no file "shots/missing.png"');
        await product.addAttachment('shots/dot.png');
        await expect(product.addAttachment('shots/dot.png')).rejects.toThrow('in the message input already');
        model.script(say('One dot.'));
        await product.send('How many pictures came?');
        await product.waitIdle();
        await product.expectReply('One dot.');
        expect(images(model.requests('main')[0])).toHaveLength(1);
      },
    },
    'refuses to add an image while a turn is still running': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(held('reply', say('First answer.')));
        await product.send('Answer slowly.');
        await model.hold('reply').reached();
        await expect(product.addAttachment('shots/dot.png')).rejects.toThrow('needs an idle product');
        model.hold('reply').release();
        await product.waitIdle();
        await product.expectReply('First answer.');
      },
    },
  },
});
