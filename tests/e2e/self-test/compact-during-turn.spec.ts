import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const PROMPT = 'Ask the first question.';
const REPLY = 'The first answer.';
const SUMMARY = 'Summary: the user asked a first question.';

selfTest('compactDuringTurn', {
  positive: {
    'returns while the turn still runs, and leaves the product busy until the compaction after it is done': {
      run: async ({ product, model }) => {
        model.script(held('first', say(['The first ', 'answer.']), 1), say('The second answer.'));
        model.lane('compaction').script(held('summing up', say(SUMMARY)));
        await product.send(PROMPT);
        await model.hold('first').reached();
        await product.compactDuringTurn();
        expect(model.requests().map((request) => [request.lane, request.state])).toEqual([['main', 'held']]);
        await expect(product.compact()).rejects.toThrow('needs an idle product');
        model.hold('first').release();
        await model.hold('summing up').reached();
        await expect(product.compactDuringTurn()).rejects.toThrow(/scheduled already|while a compaction is running/);
        model.hold('summing up').release();
        await product.waitIdle();
        expect(model.requests().map((request) => [request.lane, request.state])).toEqual([['main', 'finished'], ['compaction', 'finished']]);
        await product.send('Ask the second question.');
        await product.waitIdle();
        await product.expectReply('The second answer.');
        expect(model.requests('main')[1]?.texts('user').some((text) => text.includes(SUMMARY))).toBe(true);
      },
    },
    'sends the instruction typed after the command along with the request for the summary': {
      run: async ({ product, model }) => {
        model.script(held('first', say(['The first ', 'answer.']), 1));
        model.lane('compaction').script(say(SUMMARY));
        await product.send(PROMPT);
        await model.hold('first').reached();
        await product.compactDuringTurn('Keep the file names.');
        model.hold('first').release();
        await product.waitIdle();
        await product.expectTranscript(REPLY);
        expect(model.requests('compaction').map((request) => request.texts('user').some((text) => text.includes('Keep the file names.')))).toEqual([true]);
      },
    },
  },
  negative: {
    'fails when no turn is running': {
      run: async ({ product, model }) => {
        model.script(say(REPLY));
        await product.send(PROMPT);
        await product.waitIdle();
        await expect(product.compactDuringTurn()).rejects.toThrow('needs a running turn');
        await product.expectReply(REPLY);
        expect(model.requests('compaction')).toHaveLength(0);
      },
    },
    'fails when a compaction is scheduled already': {
      run: async ({ product, model }) => {
        model.script(held('first', say(['The first ', 'answer.']), 1));
        model.lane('compaction').script(say(SUMMARY));
        await product.send(PROMPT);
        await model.hold('first').reached();
        await product.compactDuringTurn();
        await expect(product.compactDuringTurn('Keep the file names.')).rejects.toThrow('scheduled already');
        model.hold('first').release();
        await product.waitIdle();
        await product.expectTranscript(REPLY);
        expect(model.requests('compaction').map((request) => request.texts('user').some((text) => text.includes('Keep the file names.')))).toEqual([false]);
      },
    },
  },
});
