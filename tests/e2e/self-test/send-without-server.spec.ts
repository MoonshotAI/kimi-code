import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const OFFLINE = 'Sent while kimi web is stopped.';

selfTest('sendWithoutServer', {
  positive: {
    'says it cannot connect, shows nothing as sent and gives the text back while kimi web is stopped': {
      run: async ({ product, model }) => {
        model.script(say('Before the stop.'), say('Got it after the restart.'));
        await product.send('Say something first.');
        await product.waitIdle();
        await product.expectReply('Before the stop.');
        await product.stopServer();
        await product.sendWithoutServer(OFFLINE);
        await product.expectComposer(OFFLINE);
        expect(model.requests('main')).toHaveLength(1);
        await product.startServer();
        await product.submit(OFFLINE);
        await product.waitIdle();
        await product.expectReply('Got it after the restart.');
        const sent = model.requests('main')[1]?.texts('user').filter((text) => text.includes(OFFLINE));
        expect(sent).toEqual([OFFLINE]);
      },
    },
  },
  negative: {
    'fails when kimi web runs, because the message goes out': {
      run: async ({ product, model }) => {
        model.script(say('Sent straight away.'));
        await expect(product.sendWithoutServer(OFFLINE)).rejects.toThrow('it sent');
        await product.waitIdle();
        await product.expectReply('Sent straight away.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished before anything else was sent.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.sendWithoutServer(OFFLINE)).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished before anything else was sent.');
        expect(model.requests('main')).toHaveLength(1);
      },
    },
  },
});
