import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

const SWITCH_WHILE_BUSY = 'Desktop and Web let the user switch sessions in the sidebar while the open session still runs a turn.';
const NO_SWITCH_WHILE_BUSY = {
  tui: 'The terminal UI refuses to switch sessions while a turn runs; the negative case covers it.',
  acp: 'An ACP editor sends session/load only for an idle session; the negative case covers it.',
};
const TURNS = [
  { prompt: 'Ask the first question.', reply: 'The first answer.' },
  { prompt: 'Ask the second question.', reply: 'The second answer.' },
  { prompt: 'Ask the third question.', reply: 'The third answer.' },
] as const;
const [FIRST, SECOND, THIRD] = TURNS;
const LONG_ANSWER = Array.from({ length: 80 }, (_, index) => `Paragraph number ${index + 1}.`).join('\n\n');

selfTest('openSession', {
  positive: {
    'goes back to the earlier session, shows its conversation and continues it': {
      run: async ({ product, model }) => {
        model.script(say('The earlier answer.'), say('The later answer.'), say('Back in the earlier session.'));
        await product.send('Ask the earlier question.');
        await product.waitIdle();
        await product.newSession();
        await product.send('Ask the later question.');
        await product.waitIdle();
        await product.openSession('Ask the earlier question.');
        await product.expectTranscript('Ask the earlier question.');
        await product.expectReply('The earlier answer.');
        await product.expectTranscript('Ask the later question.', 0);
        await product.send('Ask a follow-up question.');
        await product.waitIdle();
        await product.expectReply('Back in the earlier session.');
        const back = model.requests('main')[2];
        expect(back?.texts('user')).toContain('Ask the earlier question.');
        expect(back?.texts('assistant')).toContain('The earlier answer.');
        expect(back?.texts('user').some((text) => text.includes('Ask the later question.'))).toBe(false);
      },
    },
    'goes back to a session whose first prompt a long answer pushed out of sight': {
      run: async ({ product, model }) => {
        model.script(say('The earlier answer.'), say(LONG_ANSWER), say('The later answer.'));
        await product.send('Ask the earlier question.');
        await product.waitIdle();
        await product.send('Ask for a long answer.');
        await product.waitIdle();
        await product.newSession();
        await product.send('Ask the later question.');
        await product.waitIdle();
        await product.openSession('Ask the earlier question.');
        await product.expectReply('Paragraph number 80.');
        await product.expectTranscript('The earlier answer.');
      },
    },
    'goes back to the later session as well': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'), say('The second answer.'), say('More in the first session.'), say('More in the second session.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.newSession();
        await product.send('Ask the second question.');
        await product.waitIdle();
        await product.openSession('Ask the first question.');
        await product.send('Follow up in the first session.');
        await product.waitIdle();
        await product.expectReply('More in the first session.');
        await product.openSession('Ask the second question.');
        await product.expectTranscript('The second answer.');
        await product.send('Follow up in the second session.');
        await product.waitIdle();
        await product.expectReply('More in the second session.');
        const last = model.requests('main')[3];
        expect(last?.texts('user')).toContain('Ask the second question.');
        expect(last?.texts('user').some((text) => text.includes('Ask the first question.') || text.includes('Follow up in the first session.'))).toBe(false);
      },
    },
    'finds every turn of a conversation, each at its place': {
      run: async ({ product, model }) => {
        model.script(...TURNS.map(({ reply }) => say(reply)));
        for (const { prompt } of TURNS) {
          await product.send(prompt);
          await product.waitIdle();
        }
        await product.newSession();
        await product.openSession(FIRST.prompt, TURNS);
        await product.expectReply(THIRD.reply);
      },
    },
    'leaves a session whose turn still runs, and comes back to it once the turn ended': selfTestCase({ except: NO_SWITCH_WHILE_BUSY }, async ({ product, model }) => {
      model.script(say('The earlier answer.'), held('busy', say('Finished in the later session.'), 1));
      await product.send('Ask the earlier question.');
      await product.waitIdle();
      await product.newSession();
      await product.send('Take your time.');
      await model.hold('busy').reached();
      await product.openSession('Ask the earlier question.');
      await product.expectTranscript('The earlier answer.');
      model.hold('busy').release();
      await product.expectSessionBadge('Take your time.', 'unread');
      await product.openSession('Take your time.');
      await product.expectReply('Finished in the later session.');
    }),
  },
  negative: {
    'fails while a turn is running': selfTestCase({ except: { desktop: SWITCH_WHILE_BUSY, web: SWITCH_WHILE_BUSY } }, async ({ product, model }) => {
      model.script(say('The earlier answer.'), held('busy', say('Finished in the later session.'), 1));
      await product.send('Ask the earlier question.');
      await product.waitIdle();
      await product.newSession();
      await product.send('Take your time.');
      await model.hold('busy').reached();
      await expect(product.openSession('Ask the earlier question.')).rejects.toThrow('needs an idle product');
      model.hold('busy').release();
      await product.waitIdle();
      await product.expectReply('Finished in the later session.');
    }),
    'fails when the conversation is not the one that was sent': {
      run: async ({ product, model }) => {
        model.script(...TURNS.map(({ reply }) => say(reply)), say('The later answer.'));
        for (const { prompt } of TURNS) {
          await product.send(prompt);
          await product.waitIdle();
        }
        await product.newSession();
        await product.send('Ask the later question.');
        await product.waitIdle();
        const wrong = {
          'a turn is missing': [FIRST, SECOND, { prompt: 'Ask one more question.', reply: 'One more answer.' }, THIRD],
          'a turn is new': [FIRST, THIRD],
          'the last turn is new': [FIRST, SECOND],
          'a prompt changed': [FIRST, { ...SECOND, prompt: 'Ask another question.' }, THIRD],
          'an answer changed': [FIRST, { ...SECOND, reply: 'Another answer.' }, THIRD],
          'two turns changed places': [FIRST, THIRD, SECOND],
          'two answers changed places': [FIRST, { ...SECOND, reply: THIRD.reply }, { ...THIRD, reply: SECOND.reply }],
        };
        for (const [name, turns] of Object.entries(wrong)) {
          await expect(product.openSession(FIRST.prompt, turns), name).rejects.toThrow(/turn \d should be .+; 3 turns are shown, and \d should be/);
          await product.openSession('Ask the later question.');
        }
        await product.expectReply('The later answer.');
      },
    },
    'fails for a title that no session has': {
      run: async ({ product, model }) => {
        model.script(say('The only answer.'));
        await product.send('Ask the only question.');
        await product.waitIdle();
        await expect(product.openSession('Ask a question nobody asked.')).rejects.toThrow('found no session titled "Ask a question nobody asked."');
        await product.expectReply('The only answer.');
      },
    },
    'fails for the session that is already open': {
      run: async ({ product, model }) => {
        model.script(say('The only answer.'));
        await product.send('Ask the only question.');
        await product.waitIdle();
        await expect(product.openSession('Ask the only question.')).rejects.toThrow('is the session already open');
        await product.expectReply('The only answer.');
      },
    },
  },
});
