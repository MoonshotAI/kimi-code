import { agent, askUserQuestion, bash, held, httpError, read, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

const QUESTION = 'Which database should we use?';
const ASK = askUserQuestion({ questions: [{ question: QUESTION, header: 'Database', options: [{ label: 'Postgres' }, { label: 'SQLite' }], multi_select: false }] });
const CHECKS = 'Which checks should run?';
const ASK_SEVERAL = askUserQuestion(
  { questions: [{ question: CHECKS, header: 'Checks', options: [{ label: 'Lint' }, { label: 'Unit tests' }, { label: 'Smoke test' }], multi_select: true }] },
  { text: 'Some checks are optional.' },
);
const ONE_PROMPT_AT_A_TIME_ON_ACP = 'ACP has no way to queue a message for the next turn while one runs, so a turn there never holds more than one user message.';
const NO_AGENT_OPENED_TURN_ON_ACP =
  'An ACP editor sees no start of a turn the agent opens on its own, only the usage_update at its end, so expectReply cannot wait for the reply of a report turn; turn/background-task-reply-reaches-acp-editor covers that delivery with waitForUsageUpdates.';
const COUNT = { prompt: 'Count the workspace files and report the number', description: 'Count files' };
const LONG_ANSWER = Array.from({ length: 40 }, (_, index) => `Paragraph number ${index + 1}.`).join('\n\n');

selfTest('expectReply', {
  positive: {
    'waits for the reply of the turn a background agent opens to report back': selfTestCase({ except: { acp: NO_AGENT_OPENED_TURN_ON_ACP } }, async ({ product, model }) => {
      model.script(agent({ ...COUNT, run_in_background: true }), say('Started the count.'), say('The count is done: 42 files.'));
      model.scriptFor(COUNT.prompt, held('counting', say('Counted 42 files.')));
      await product.send('Count the workspace files with a helper.');
      await product.expectReply('Started the count.');
      await model.hold('counting').reached();
      model.hold('counting').release();
      await product.expectReply('The count is done: 42 files.');
    }),
    'finds the start of a reply longer than the screen while a background agent still runs': selfTestCase({ except: { acp: NO_AGENT_OPENED_TURN_ON_ACP } }, async ({ product, model }) => {
      model.script(agent({ ...COUNT, run_in_background: true }), say(`Started the count.\n\n${LONG_ANSWER}`), say('The count is done: 42 files.'));
      model.scriptFor(COUNT.prompt, held('counting', say('Counted 42 files.')));
      await product.send('Count the workspace files with a helper, and explain at length meanwhile.');
      await model.hold('counting').reached();
      await product.waitIdle();
      await product.expectReply('Started the count.');
      model.hold('counting').release();
      await product.expectReply('The count is done: 42 files.');
    }),
    'finds a reply while a background agent opens an approval, and leaves nothing in the message input': selfTestCase({ except: { acp: NO_AGENT_OPENED_TURN_ON_ACP } }, async ({ product, model, workspace }) => {
      const command = 'echo counted > count.txt';
      model.script(agent({ ...COUNT, run_in_background: true }), say('Started the count.'), say('The count is done.'), say('Nothing else to do.'));
      model.scriptFor(COUNT.prompt, held('counting', bash({ command, description: 'Write the count' })), say('Counted 42 files.'));
      await product.send('Count the workspace files with a helper.');
      await product.waitIdle();
      await model.hold('counting').reached();
      const found = product.expectReply('Started the count.');
      model.hold('counting').release();
      await found;
      await product.expectApproval({ name: 'Bash', target: command, from: COUNT.description });
      await product.approve();
      await product.expectReply('The count is done.');
      await product.waitIdle();
      await workspace.expectFile('count.txt', 'counted\n');
      await product.send('Anything else?');
      await product.expectReply('Nothing else to do.');
      expect(model.requests('main').at(-1)?.userTextsSinceReply.join('\n'), '检查时打的字没有混进下一条消息').toMatch(/^Anything else\?$/m);
    }),
    'finds a reply above an approval of a background agent, and leaves the approval unanswered': selfTestCase({ except: { acp: NO_AGENT_OPENED_TURN_ON_ACP } }, async ({ product, model, workspace }) => {
      const command = 'echo counted > count.txt';
      model.script(agent({ ...COUNT, run_in_background: true }), say('Started the count.'), say('The count is done.'));
      model.scriptFor(COUNT.prompt, held('counting', bash({ command, description: 'Write the count' })), say('Counted 42 files.'));
      await product.send('Count the workspace files with a helper.');
      await product.waitIdle();
      await model.hold('counting').reached();
      model.hold('counting').release();
      await product.expectApproval({ name: 'Bash', target: command, from: COUNT.description });
      await product.expectReply('Started the count.');
      await product.expectApproval({ name: 'Bash', target: command, from: COUNT.description });
      await workspace.expectMissing('count.txt');
      await product.approve();
      await product.expectReply('The count is done.');
      await workspace.expectFile('count.txt', 'counted\n');
    }),
    'finds a reply above a question that takes several answers, and leaves the question unanswered': {
      exceptVariants: { 'bare-editor': 'An editor without forms gets a permission request, which takes a single option.' },
      run: async ({ product, model }) => {
        model.script(ASK_SEVERAL, say('Noted the checks.'));
        await product.send('Help me choose the checks.');
        await expect(product.waitIdle()).rejects.toThrow('a question is pending');
        await product.expectReply('Some checks are optional.');
        await product.answerSeveral(['Lint', 'Smoke test']);
        await product.waitIdle();
        expect(model.requests('main')[1]?.texts('tool').map((text) => JSON.parse(text) as unknown)).toEqual([{ answers: { [CHECKS]: 'Lint, Smoke test' } }]);
        await product.expectReply('Noted the checks.');
      },
    },
    'finds text once in this turn even though an earlier turn said it too': {
      run: async ({ product, model }) => {
        model.script(say('Same answer as before.'), say('Same answer as before.'));
        await product.send('Answer once.');
        await product.waitIdle();
        await product.expectReply('Same answer as before.');
        await product.send('Answer again.');
        await product.waitIdle();
        await product.expectReply('Same answer as before.');
      },
    },
    'finds the text the assistant replied with': {
      run: async ({ product, model }) => {
        model.script(say('The sky is blue.'));
        await product.send('What colour is the sky?');
        await product.waitIdle();
        await product.expectReply('The sky is blue.');
      },
    },
    'finds text in a later paragraph of the reply': {
      run: async ({ product, model }) => {
        model.script(say('The first paragraph.\n\nThe second paragraph.'));
        await product.send('Answer in two paragraphs.');
        await product.waitIdle();
        await product.expectReply('The first paragraph.');
        await product.expectReply('The second paragraph.');
      },
    },
    'finds a reply whose first words read like the start of a tool card': {
      run: async ({ product, model }) => {
        model.script(say('Used the cached answer because nothing changed.'), say('Read 2 files and found nothing new.'), say('Waited for a background task and it is done.'));
        await product.send('Answer from the cache.');
        await product.waitIdle();
        await product.expectReply('Used the cached answer because nothing changed.');
        await product.send('Summarise what you read.');
        await product.waitIdle();
        await product.expectReply('Read 2 files and found nothing new.');
        await product.send('Report on the task.');
        await product.waitIdle();
        await product.expectReply('Waited for a background task and it is done.');
      },
    },
    'finds a reply that reads like a tool title and arrives after the check started': {
      run: async ({ product, model }) => {
        model.script(held('later', say('Read 2 files before you deploy.')));
        await product.send('Tell me what to do before the deploy.');
        await model.hold('later').reached();
        const found = product.expectReply('Read 2 files before you deploy.');
        model.hold('later').release();
        await found;
        await product.waitIdle();
      },
    },
    'finds text after a line of the reply that quotes a prompt marker': {
      run: async ({ product, model }) => {
        model.script(say('Terminal transcript:\n\n❯ echo one\n\nThe command printed one line.'));
        await product.send('Show me a terminal transcript.');
        await product.waitIdle();
        await product.expectReply('Terminal transcript:');
        await product.expectReply('The command printed one line.');
      },
    },
    'finds text in and around a bullet list in the reply': {
      run: async ({ product, model }) => {
        model.script(say('The plan has two steps:\n\n- gather the facts\n- write them down\n\nThat is the whole plan.'));
        await product.send('Give me a plan as a list.');
        await product.waitIdle();
        await product.expectReply('The plan has two steps:');
        await product.expectReply('write them down');
        await product.expectReply('That is the whole plan.');
      },
    },
    'finds text after a horizontal rule in the reply': {
      run: async ({ product, model }) => {
        model.script(say('First section.\n\n---\n\nSecond section.'));
        await product.send('Answer in two sections.');
        await product.waitIdle();
        await product.expectReply('First section.');
        await product.expectReply('Second section.');
      },
    },
  },
  negative: {
    'does not take the message of a failed turn for a reply': {
      workspace: { 'a.txt': 'hello\n' },
      run: async ({ product, model }) => {
        model.script(read('a.txt', { text: 'Looking at the file now.' }), httpError(400, { message: 'the gateway refused this request' }));
        await product.send('Read a.txt for me.');
        await product.waitIdle();
        await expect(product.expectReply('the gateway refused this request')).rejects.toThrow('did not find');
        await product.expectError('the gateway refused this request');
        await product.expectReply('Looking at the file now.');
      },
    },
    'fails when the text opens and closes a reply longer than the screen': {
      run: async ({ product, model }) => {
        const paragraphs = Array.from({ length: 40 }, (_, index) => `Paragraph number ${index + 1}.`);
        model.script(say(['Marker sentence.', ...paragraphs, 'Marker sentence.'].join('\n\n')));
        await product.send('Answer at length, and open and close with the marker.');
        await product.waitIdle();
        await expect(product.expectReply('Marker sentence.')).rejects.toThrow('2 times');
        await product.expectReply('Paragraph number 40.');
      },
    },
    'fails when the text appears twice in the replies of this turn': {
      run: async ({ product, model }) => {
        model.script(say('Ready now. Ready now.'));
        await product.send('Say you are ready, twice.');
        await product.waitIdle();
        await expect(product.expectReply('Ready now.')).rejects.toThrow('2 times');
        await product.expectReply('Ready now. Ready now.');
      },
    },
    'fails when the text appears once before a tool call and once after it': {
      workspace: { 'a.txt': 'hello\n' },
      run: async ({ product, model }) => {
        model.script(read('a.txt', { text: 'Checking the file.' }), say('Checking the file. It says hello.'));
        await product.send('Check a.txt and say what it holds.');
        await product.waitIdle();
        await expect(product.expectReply('Checking the file.')).rejects.toThrow('2 times');
        await product.expectReply('It says hello.');
      },
    },
    'fails when the assistant replied with something else': {
      run: async ({ product, model }) => {
        model.script(say('The grass is green.'));
        await product.send('What colour is the sky?');
        await product.waitIdle();
        await expect(product.expectReply('The sky is blue.')).rejects.toThrow('did not find "The sky is blue."');
        await product.expectReply('The grass is green.');
      },
    },
    'does not join the words before a tool call with the words after it': {
      workspace: { 'a.txt': 'hello\n' },
      run: async ({ product, model }) => {
        model.script(read('a.txt', { text: 'Before the tool.' }), say('After the tool.'));
        await product.send('Say something, read a.txt, then say something else.');
        await product.waitIdle();
        await expect(product.expectReply('Before the tool.After the tool.')).rejects.toThrow('did not find "Before the tool.After the tool."');
        await product.expectReply('Before the tool.');
        await product.expectReply('After the tool.');
      },
    },
    'does not take the answers a question collected for a reply': {
      run: async ({ product, model }) => {
        model.script(ASK, say('Noted the choice.'));
        await product.send('Help me choose a database.');
        await product.answer('SQLite');
        await product.waitIdle();
        await expect(product.expectReply('SQLite')).rejects.toThrow('did not find "SQLite"');
        await expect(product.expectReply(QUESTION)).rejects.toThrow(`did not find "${QUESTION}"`);
        await expect(product.expectReply('Collected your answers')).rejects.toThrow('did not find "Collected your answers"');
        await product.expectReply('Noted the choice.');
      },
    },
    'does not take the note of a dismissed question for a reply': {
      run: async ({ product, model }) => {
        model.script(ASK, say('I will pick one myself.'));
        await product.send('Help me choose a database.');
        await product.dismissQuestion();
        await product.waitIdle();
        await expect(product.expectReply('dismissed the question')).rejects.toThrow('did not find "dismissed the question"');
        await expect(product.expectReply(QUESTION)).rejects.toThrow(`did not find "${QUESTION}"`);
        await product.expectReply('I will pick one myself.');
      },
    },
    'does not take a tool card for a reply': {
      workspace: { 'a.txt': 'hello\n' },
      run: async ({ product, model }) => {
        model.script(read('a.txt'), say('I looked at the file.'));
        await product.send('Look at the file.');
        await product.waitIdle();
        await expect(product.expectReply('Used Read (a.txt)')).rejects.toThrow('did not find "Used Read (a.txt)"');
        await expect(product.expectReply('a.txt')).rejects.toThrow('did not find "a.txt"');
        await product.expectReply('I looked at the file.');
      },
    },
    'does not take a reply from an earlier turn': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'), say('The second answer.'));
        await product.send('Ask once.');
        await product.waitIdle();
        await product.expectReply('The first answer.');
        await product.send('Ask again.');
        await product.waitIdle();
        await expect(product.expectReply('The first answer.')).rejects.toThrow('did not find "The first answer."');
        await product.expectReply('The second answer.');
      },
    },
    'does not take a reply that came before a steered message': selfTestCase({ except: { acp: ONE_PROMPT_AT_A_TIME_ON_ACP } }, async ({ product, model }) => {
      model.script(held('drafting', say(['Drafting the ', 'notes now.']), 1), say('Switched to the release profile.'));
      await product.send('Draft the release notes.');
      await model.hold('drafting').reached();
      await product.expectReply('Drafting the');
      await product.steer('Use the release profile.');
      await product.waitIdle();
      await expect(product.expectReply('Drafting the')).rejects.toThrow('did not find "Drafting the"');
      await product.expectReply('Switched to the release profile.');
    }),
    'does not take the reply to an earlier queued message': selfTestCase({ except: { acp: ONE_PROMPT_AT_A_TIME_ON_ACP } }, async ({ product, model }) => {
      model.script(held('first', say(['Working on the ', 'first answer.']), 1), say('The earlier queued answer.'), say('The later queued answer.'));
      await product.send('Start the first answer.');
      await model.hold('first').reached();
      await product.queue('Answer the earlier queued message.');
      await product.queue('Answer the later queued message.');
      model.hold('first').release();
      await product.waitIdle();
      await expect(product.expectReply('The earlier queued answer.')).rejects.toThrow('did not find "The earlier queued answer."');
      await product.expectReply('The later queued answer.');
    }),
    'does not take the prompt the user typed for a reply': {
      run: async ({ product, model }) => {
        model.script(say('Noted.'));
        await product.send('Repeat after me: the sky is blue.');
        await product.waitIdle();
        await expect(product.expectReply('the sky is blue')).rejects.toThrow('did not find "the sky is blue"');
        await product.expectReply('Noted.');
      },
    },
  },
});
