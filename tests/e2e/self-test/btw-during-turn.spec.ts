import { bash, held, httpError, kimiModelOptions, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const PROMPT = 'Which package manager does the build use?';
const REPLY = 'The build uses pnpm.';
const SIDE_QUESTION = 'How long does a build take?';
const SIDE_REPLY = 'A build takes about ten minutes.';
const MARKER = "printf 'x\\n' > marker.txt";

/** On k3.1-pro a side question does not reuse the prompt cache of the conversation yet, which fails the closing checks. */
const SIDE_QUESTION_MODEL = kimiModelOptions('k3.2-flash');

selfTest('btwDuringTurn', {
  positive: {
    'shows the side answer while the main reply is still being written, and leaves that reply running': {
      provider: SIDE_QUESTION_MODEL,
      run: async ({ product, model }) => {
        model.script(held('first', say(['The build ', 'uses pnpm.']), 1));
        model.lane('subagent').script(say(SIDE_REPLY));
        await product.send(PROMPT);
        await model.hold('first').reached();
        await product.btwDuringTurn(SIDE_QUESTION, SIDE_REPLY);
        expect(model.requests('main').map((request) => request.state)).toEqual(['held']);
        await expect(product.btw(SIDE_QUESTION, SIDE_REPLY)).rejects.toThrow('needs an idle product');
        model.hold('first').release();
        await product.waitIdle();
        await product.expectReply(REPLY);
        expect(model.requests('subagent').map((request) => request.userTextsSinceReply.at(-1))).toEqual([SIDE_QUESTION]);
      },
    },
  },
  negative: {
    'fails when the model service refuses the side question, and closes the side view while the main reply goes on': {
      provider: SIDE_QUESTION_MODEL,
      run: async ({ product, model }) => {
        model.script(held('first', say(['The build ', 'uses pnpm.']), 1));
        model.lane('subagent').script(httpError(400, { message: 'The example service refused the side question.' }));
        await product.send(PROMPT);
        await model.hold('first').reached();
        await expect(product.btwDuringTurn(SIDE_QUESTION, SIDE_REPLY)).rejects.toThrow('ended without');
        model.hold('first').release();
        await product.waitIdle();
        await product.expectReply(REPLY);
        expect(model.requests('main').map((request) => request.state)).toEqual(['finished']);
      },
    },
    'fails when no turn is running': {
      provider: SIDE_QUESTION_MODEL,
      run: async ({ product, model }) => {
        model.script(say(REPLY));
        await product.send(PROMPT);
        await product.waitIdle();
        await expect(product.btwDuringTurn(SIDE_QUESTION, SIDE_REPLY)).rejects.toThrow('needs a running turn');
        await product.expectReply(REPLY);
        expect(model.requests('subagent')).toHaveLength(0);
      },
    },
    'fails while an approval is pending': {
      provider: SIDE_QUESTION_MODEL,
      run: async ({ product, model, workspace }) => {
        model.script(bash(MARKER), say('I did not write it.'));
        await product.send('Write the marker.');
        await product.expectApproval({ name: 'Bash', target: MARKER });
        await expect(product.btwDuringTurn(SIDE_QUESTION, SIDE_REPLY)).rejects.toThrow('while an approval is pending');
        await product.reject();
        await product.waitIdle();
        await product.expectReply('I did not write it.');
        expect(model.requests('subagent')).toHaveLength(0);
        await workspace.expectMissing('marker.txt');
      },
    },
  },
});
