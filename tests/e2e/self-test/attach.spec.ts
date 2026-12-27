import { held, say, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
const FILES = { 'shots/dot.png': DOT, 'notes.txt': 'Release checklist: bump the version.\n' };

function images(request: ModelRequest | undefined): readonly string[] {
  return (request?.view.messages ?? []).filter((message) => message.role === 'user').flatMap((message) => message.parts.flatMap((part) => (part.type === 'image' ? [part.url] : [])));
}

selfTest('attach', {
  positive: {
    'attaches an image through the file picker and sends it with the text': {
      workspace: FILES,
      provider: { capabilities: ['image_in'] },
      run: async ({ product, model }) => {
        model.script(say('A single dot.'));
        await product.attach('shots/dot.png', 'What is in this picture?');
        await product.waitIdle();
        await product.expectReply('A single dot.');
        const [request] = model.requests('main');
        expect(request?.userTextsSinceReply.join('\n')).toContain('What is in this picture?');
        expect(images(request)).toHaveLength(1);
      },
    },
    'attaches a text file through the file picker and the request names it': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say('Checked.'));
        await product.attach('notes.txt', 'Check these notes.');
        await product.waitIdle();
        await product.expectReply('Checked.');
        const sent = model.requests('main')[0]?.userTextsSinceReply.join('\n') ?? '';
        expect(sent).toContain('notes.txt');
        expect(sent).toContain('Check these notes.');
      },
    },
  },
  negative: {
    'refuses a path that is not a file inside the workspace, and a text the product would read as a command': {
      workspace: FILES,
      run: async ({ product, model }) => {
        await expect(product.attach('/etc/hosts', 'Read it.')).rejects.toThrow('relative');
        await expect(product.attach('shots/', 'Read it.')).rejects.toThrow('relative');
        await expect(product.attach('notes.txt', '!ls')).rejects.toThrow('cannot take a prompt that starts with');
        model.script(say('Still here.'));
        await product.send('Are you still there?');
        await product.waitIdle();
        await product.expectReply('Still here.');
      },
    },
    'fails for a file that is not in the workspace': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await product.expectReply('Ready.');
        await expect(product.attach('shots/missing.png', 'Look at it.')).rejects.toThrow('found no file "shots/missing.png"');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
    'refuses to attach while a turn is still running': {
      workspace: FILES,
      run: async ({ product, model }) => {
        model.script(held('reply', say('First answer.')));
        await product.send('Answer slowly.');
        await model.hold('reply').reached();
        await expect(product.attach('notes.txt', 'Check these notes.')).rejects.toThrow('needs an idle product');
        model.hold('reply').release();
        await product.waitIdle();
        await product.expectReply('First answer.');
      },
    },
  },
});
