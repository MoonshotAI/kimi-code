import { agent, askUserQuestion, held, read, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

const QUESTION = 'Which database should we use?';
const VERY_LONG_ANSWER = Array.from({ length: 80 }, (_, index) => `Paragraph number ${index + 1}.`).join('\n\n');
const EARLIER_PAGES_TURNS = 32;
const KEEPS_ONLY_THE_LATEST_TURNS = 'The terminal UI keeps only the latest turns of a long session in its transcript (15 by default), so the first turn is not there to find.';
const ASK = askUserQuestion({ questions: [{ question: QUESTION, header: 'Database', options: [{ label: 'Postgres' }, { label: 'SQLite' }], multi_select: false }] });
const NO_AGENT_OPENED_TURN_ON_ACP =
  'An ACP editor sees no start of a turn the agent opens on its own, only the usage_update at its end, so the steps cannot wait for the reply of the report turn; turn/background-task-reply-reaches-acp-editor covers that delivery with waitForUsageUpdates.';
const LONG_ANSWER = Array.from({ length: 40 }, (_, index) => `Paragraph number ${index + 1}.`).join('\n\n');
const COUNT = { prompt: 'Count the workspace files and report the number', description: 'Count files' };
const WIDE_MARKER = 'The marker between the wide lines.';
const wideLines = (first: number, count: number): string[] => Array.from({ length: count }, (_, index) => `第 ${first + index} 行：这一行用中文写成，每个字占两格。`);
const WIDE_ANSWER = [...wideLines(1, 1), WIDE_MARKER, ...wideLines(2, 10)].join('\n\n');

const SESSION_LOAD_LAG_MS = 1_500;
const LAG_ONLY_ON_WEB = 'Only the Web driver can postpone the session subscription after a reopen, the way a loaded machine answers it late.';

selfTest('expectTranscript', {
  positive: {
    'finds a prompt written by another terminal after reopening while the session loads late': selfTestCase({ sessionLoadLagMs: SESSION_LOAD_LAG_MS, onlyOn: ['web'], reason: LAG_ONLY_ON_WEB }, async ({ product, model, secondTerminal }) => {
      model.script(say('Ready to build.'), held('build', say('Build finished.')));
      const terminal = await secondTerminal();
      await terminal.send('Get ready to build.');
      await terminal.waitIdle();
      await terminal.expectReply('Ready to build.');
      await terminal.send('Start the long build.');
      await model.hold('build').reached();
      await product.restart();
      await product.expectTranscript('Start the long build.');
      model.hold('build').release();
      await terminal.waitIdle();
      await terminal.expectReply('Build finished.');
    }),
    'finds a prompt and a reply from an earlier turn': {
      run: async ({ product, model }) => {
        model.script(say('An early answer.'), say('A later answer.'));
        await product.send('Ask early.');
        await product.waitIdle();
        await product.send('Ask later.');
        await product.waitIdle();
        await product.expectTranscript('Ask early.');
        await product.expectTranscript('An early answer.');
        await expect(product.expectTranscript('Ask early.', 0)).rejects.toMatchObject({ text: 'Ask early.', count: 1 });
        await product.expectReply('A later answer.');
      },
    },
    'finds a prompt and a reply that a long answer pushed out of sight, and still follows the next turn': {
      run: async ({ product, model }) => {
        model.script(say('An early answer.'), say(VERY_LONG_ANSWER), say('A later answer.'), say('The answer after reading.'));
        await product.send('Ask early.');
        await product.waitIdle();
        await product.send('Ask for a long answer.');
        await product.waitIdle();
        await product.send('Ask later.');
        await product.waitIdle();
        await product.expectTranscript('Ask early.');
        await product.expectTranscript('An early answer.');
        await product.expectTranscript('Paragraph number 40.');
        await product.send('Ask after reading.');
        await product.waitIdle();
        await product.expectReply('The answer after reading.');
      },
    },
    'finds the first turn of a long session the product reopens only from its latest messages': selfTestCase({ except: { tui: KEEPS_ONLY_THE_LATEST_TURNS } }, async ({ product, model }) => {
      model.script(...Array.from({ length: EARLIER_PAGES_TURNS }, (_, index) => say(`Answer number ${index + 1}.`)));
      for (let turn = 1; turn <= EARLIER_PAGES_TURNS; turn += 1) {
        await product.send(`Question number ${turn}.`);
        await product.waitIdle();
      }
      await product.restart();
      await product.expectTranscript('Answer number 1.');
    }),
    'finds a line once when the reply around it is written in wide characters and spans two pages': {
      run: async ({ product, model }) => {
        model.script(say(WIDE_ANSWER));
        await product.send('Answer in wide characters.');
        await product.waitIdle();
        await product.expectTranscript(WIDE_MARKER);
      },
    },
    'finds a reply that follows a tool call': {
      workspace: { 'a.txt': 'hello\n' },
      run: async ({ product, model }) => {
        model.script(read('a.txt'), say('The file says hello.'));
        await product.send('Read a.txt.');
        await product.waitIdle();
        await product.expectTranscript('The file says hello.');
      },
    },
    'finds the start of a reply longer than the screen while a background agent still runs': selfTestCase({ except: { acp: NO_AGENT_OPENED_TURN_ON_ACP } }, async ({ product, model }) => {
      model.script(agent({ ...COUNT, run_in_background: true }), say(`Started the count.\n\n${LONG_ANSWER}`), say('The count is done: 42 files.'));
      model.scriptFor(COUNT.prompt, held('counting', say('Counted 42 files.')));
      await product.send('Count the workspace files with a helper, and explain at length meanwhile.');
      await model.hold('counting').reached();
      await product.waitIdle();
      await product.expectTranscript('Started the count.');
      model.hold('counting').release();
      await product.expectReply('The count is done: 42 files.');
    }),
  },
  negative: {
    'fails when the conversation never had the text': {
      run: async ({ product, model }) => {
        model.script(say('Only this answer.'));
        await product.send('Answer once.');
        await product.waitIdle();
        await expect(product.expectTranscript('An answer nobody gave.')).rejects.toThrow('did not find');
        await product.expectTranscript('An answer nobody gave.', 0);
        await product.expectTranscript('Only this answer.');
      },
    },
    'fails when the text appears in two turns': {
      run: async ({ product, model }) => {
        model.script(say('A repeated answer.'), say('A repeated answer.'));
        await product.send('Answer the first time.');
        await product.waitIdle();
        await product.send('Answer the second time.');
        await product.waitIdle();
        await expect(product.expectTranscript('A repeated answer.')).rejects.toThrow('2 times');
        await expect(product.expectTranscript('A repeated answer.', 0)).rejects.toMatchObject({ text: 'A repeated answer.', count: 2 });
        await product.expectReply('A repeated answer.');
      },
    },
    'fails when the text appears twice and a long answer pushed one out of sight': {
      run: async ({ product, model }) => {
        model.script(say('A repeated answer.'), say(VERY_LONG_ANSWER), say('A repeated answer.'));
        await product.send('Answer the first time.');
        await product.waitIdle();
        await product.send('Ask for a long answer.');
        await product.waitIdle();
        await product.send('Answer the second time.');
        await product.waitIdle();
        await expect(product.expectTranscript('A repeated answer.')).rejects.toThrow('2 times');
        await product.expectReply('A repeated answer.');
      },
    },
    'does not take the answers a question collected for a message': {
      run: async ({ product, model }) => {
        model.script(ASK, say('Noted the choice.'));
        await product.send('Help me choose a database.');
        await product.answer('SQLite');
        await product.waitIdle();
        await expect(product.expectTranscript('SQLite')).rejects.toThrow('did not find');
        await expect(product.expectTranscript(QUESTION)).rejects.toThrow('did not find');
        await product.expectTranscript('Noted the choice.');
      },
    },
    'does not take a tool card for a message': {
      workspace: { 'notes-only.txt': 'hello\n' },
      run: async ({ product, model }) => {
        model.script(read('notes-only.txt'), say('Read it.'));
        await product.send('Read the notes.');
        await product.waitIdle();
        await expect(product.expectTranscript('notes-only.txt')).rejects.toThrow('did not find');
        await product.expectTranscript('Read it.');
      },
    },
  },
});
