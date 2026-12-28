import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const ADDITION = 'Add a title.';
const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

selfTest('steerOffline', {
  positive: {
    'gets the message back while the turn keeps running, then lets the page go on': {
      run: async ({ product, model }) => {
        model.script(held('writing', say(['The page ', 'is written.']), 1), say('Titled.'));
        await product.send('Write the page.');
        await model.hold('writing').reached();
        await product.steerOffline(ADDITION);
        model.hold('writing').release();
        await product.waitIdle();
        await product.expectComposer(ADDITION);
        await product.submit(ADDITION);
        await product.waitIdle();
        await product.expectReply('Titled.');
        expect(model.requests('main')).toHaveLength(2);
      },
    },
    'gets the message back together with its image': {
      workspace: { 'dot.png': DOT },
      provider: { capabilities: ['image_in'] },
      run: async ({ product, model }) => {
        model.script(held('writing', say(['The page ', 'is written.']), 1), say('Titled.'));
        await product.send('Write the page.');
        await model.hold('writing').reached();
        await product.steerOffline(ADDITION, 'dot.png');
        model.hold('writing').release();
        await product.waitIdle();
        await product.expectComposer(ADDITION);
        await product.submit(ADDITION);
        await product.waitIdle();
        await product.expectReply('Titled.');
        expect(model.requests('main')).toHaveLength(2);
      },
    },
  },
  negative: {
    'fails when no turn is running': {
      run: async ({ product, model }) => {
        model.script(say('Ready.'));
        await product.send('Are you ready?');
        await product.waitIdle();
        await expect(product.steerOffline(ADDITION)).rejects.toThrow('steerOffline()');
        await product.expectReply('Ready.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
