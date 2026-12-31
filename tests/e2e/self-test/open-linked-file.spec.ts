import { say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';


selfTest('openLinkedFile', {
  positive: {
    'opens the file behind a link in the reply': {
      workspace: { 'notes.txt': 'Bump the version.\n' },
      run: async ({ product, model }) => {
        model.script(say('See [the notes](notes.txt).'));
        await product.send('Where are the notes?');
        await product.waitIdle();
        await product.openLinkedFile('the notes', 'Bump the version.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
  negative: {
    'fails when the opened file does not hold the line': {
      workspace: { 'notes.txt': 'Bump the version.\n' },
      run: async ({ product, model }) => {
        model.script(say('See [the notes](notes.txt).'));
        await product.send('Where are the notes?');
        await product.waitIdle();
        await expect(product.openLinkedFile('the notes', 'Tag the commit.')).rejects.toThrow('Tag the commit.');
        await product.expectReply('See the notes.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
    'fails when the reply has no such link': {
      workspace: { 'notes.txt': 'Bump the version.\n' },
      run: async ({ product, model }) => {
        model.script(say('There are none.'));
        await product.send('Where are the notes?');
        await product.waitIdle();
        await expect(product.openLinkedFile('the notes', 'Bump the version.')).rejects.toThrow('needs one file link');
        await product.expectReply('There are none.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
