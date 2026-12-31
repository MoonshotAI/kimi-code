import { bash, held, say, think, type ReplyStep } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

const PROMPT = 'Draft the release notes.';
const STEERED = 'Use the release profile.';
const MARKER = "printf 'x\\n' > marker.txt";
const LONG_ANSWER = Array.from({ length: 40 }, (_, index) => `Paragraph number ${index + 1}.`).join('\n\n');
const GATED = "printf 'rea%s\\n' dy; while [ ! -f gate.txt ]; do sleep 0.1; done; printf 'buil%s\\n' t";

selfTest('steer', {
  positive: {
    'reaches the model while it is writing its reply, which starts the request over': {
      run: async ({ product, model }) => {
        model.script(held('drafting', say(['Drafting the ', 'notes now.']), 1), say('Drafting them with the release profile.'));
        await product.send(PROMPT);
        await model.hold('drafting').reached();
        await product.steer(STEERED);
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests.map((request) => request.state)).toEqual(['aborted', 'finished']);
        expect(requests[1]?.userTextsSinceReply.at(-1)).toBe(STEERED);
        await product.expectReply('Drafting them with the release profile.');
      },
    },
    'returns once the model writing its reply takes the steer, before the next reply writes anything': {
      run: async ({ product, model }) => {
        model.script(
          held('drafting', say(['Drafting the ', 'notes now.']), 1),
          held('answering', say('Drafting them with the release profile.'), 0),
        );
        await product.send(PROMPT);
        await model.hold('drafting').reached();
        await product.steer(STEERED);
        const answering = await model.hold('answering').reached();
        expect(answering.userTextsSinceReply.at(-1)).toBe(STEERED);
        model.hold('answering').release();
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.state)).toEqual(['aborted', 'finished']);
        await product.expectReply('Drafting them with the release profile.');
      },
    },
    'steers the same words again after a long answer pushed the first steer off the screen': selfTestCase(
      { except: { acp: 'An ACP editor has no screen an answer could push a message off. The case below steers the same words twice there.' } },
      async ({ product, model }) => {
        model.script(
          held('drafting', say(['Drafting the ', 'notes now.']), 1),
          held('long', say([LONG_ANSWER, ' Still drafting.']), 1),
          say('Drafting them with the release profile.'),
        );
        await product.send(PROMPT);
        await model.hold('drafting').reached();
        await product.steer(STEERED);
        await model.hold('long').reached();
        await product.steer(STEERED);
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests.map((request) => request.state)).toEqual(['aborted', 'aborted', 'finished']);
        expect(requests[2]?.userTextsSinceReply.at(-1)).toBe(STEERED);
        await product.expectReply('Drafting them with the release profile.');
      },
    ),
    'steers the same words again once the editor has shown the answer to the first steer': selfTestCase(
      { onlyOn: ['acp'], reason: 'The other clients steer the same words twice in the case above.' },
      async ({ product, model }) => {
        model.script(
          held('drafting', say(['Drafting the ', 'notes now.']), 1),
          held('profile', say(['Reading the release ', 'profile.']), 1),
          say('Drafting them with the release profile.'),
        );
        await product.send(PROMPT);
        await model.hold('drafting').reached();
        await product.steer(STEERED);
        await model.hold('profile').reached();
        await product.expectReply('Reading the');
        await product.steer(STEERED);
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests.map((request) => request.state)).toEqual(['aborted', 'aborted', 'finished']);
        expect(requests[2]?.userTextsSinceReply.at(-1)).toBe(STEERED);
        await product.expectReply('Drafting them with the release profile.');
      },
    ),
    'reaches the model while it is thinking, which starts the request over': {
      run: async ({ product, model }) => {
        model.script(
          held('thinking', think(['Looking at the notes', ' from the last release']), 1),
          think('The user wants the release profile, so I read it first and then draft the notes from it, section by section.', say('Drafting them with the release profile.')),
        );
        await product.send(PROMPT);
        await model.hold('thinking').reached();
        await product.steer(STEERED);
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests.map((request) => request.state)).toEqual(['aborted', 'finished']);
        expect(requests[1]?.userTextsSinceReply.at(-1)).toBe(STEERED);
        await product.expectReply('Drafting them with the release profile.');
      },
    },
    'shows the steered message while a command runs and delivers it after the command result': {
      run: async ({ product, model, workspace }) => {
        const answer = (): ReplyStep => held('answering', say('Built with the release profile.'), 0);
        model.script(
          bash(GATED),
          (request) => {
            if (request.userTextsSinceReply.includes(STEERED)) return answer();
            model.script(answer());
            return say('Finished the build first.');
          },
        );
        await product.send('Run the slow build.');
        await product.approve();
        await product.expectTool({ name: 'Bash', target: GATED, status: 'running', output: 'ready' });
        await product.steer(STEERED);
        expect(model.requests('main')).toHaveLength(1);
        await workspace.write('gate.txt', '');
        const answered = await model.hold('answering').reached();
        expect(answered.userTextsSinceReply.at(-1)).toBe(STEERED);
        expect(answered.texts('tool').join('\n')).toMatch(/(^|\n)built(\n|$)/);
        model.hold('answering').release();
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests.map((request) => request.state)).toEqual(requests.map(() => 'finished'));
        await product.expectReply('Built with the release profile.');
      },
    },
  },
  negative: {
    'fails when no turn is running': {
      run: async ({ product, model }) => {
        await expect(product.steer(STEERED)).rejects.toThrow('needs a running turn');
        model.script(say('Nothing was steered.'));
        await product.send(PROMPT);
        await product.waitIdle();
        await expect(product.steer(STEERED)).rejects.toThrow('needs a running turn');
        expect(model.requests('main').map((request) => request.userTextsSinceReply)).toEqual([[PROMPT]]);
        await product.expectReply('Nothing was steered.');
      },
    },
    'fails while an approval is pending': {
      run: async ({ product, model, workspace }) => {
        model.script(bash(MARKER), say('I did not write it.'));
        await product.send('Write the marker.');
        await product.expectApproval({ name: 'Bash', target: MARKER });
        await expect(product.steer(STEERED)).rejects.toThrow('while an approval is pending');
        await product.reject();
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(2);
        expect(model.requests('main').flatMap((request) => request.texts('user')).join('\n')).not.toContain(STEERED);
        await product.expectTool({ name: 'Bash', target: MARKER, status: 'rejected' });
        await workspace.expectMissing('marker.txt');
      },
    },
    'fails while messages wait in the queue': selfTestCase(
      { except: { acp: 'ACP has no way to leave a message in a queue: _session/steering puts it into the running turn.' } },
      async ({ product, model }) => {
        const queued = 'Then answer this.';
        model.script(held('drafting', say(['Drafting the ', 'notes now.']), 1), say('Queued message answered.'));
        await product.send(PROMPT);
        await model.hold('drafting').reached();
        await product.queue(queued);
        await expect(product.steer(STEERED)).rejects.toThrow('needs an empty queue');
        model.hold('drafting').release();
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests.map((request) => request.state)).toEqual(['finished', 'finished']);
        expect(requests.map((request) => request.userTextsSinceReply)).toEqual([[PROMPT], [queued]]);
        await product.expectReply('Queued message answered.');
      },
    ),
  },
});
