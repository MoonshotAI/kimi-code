import { bash, say } from '@moonshot-ai/testkit/model';

import { busyTerminal, expect, occupyImportedSession, selfTest, selfTestCase, TERMINAL_AND_WEB } from '../support/scenario';

const REPLYING = 'is running a turn right now';

selfTest('takeOver', {
  positive: {
    'gets an imported session from the terminal, after a first refusal, and sends the message once': selfTestCase(
      { onlyOn: ['desktop'], reason: 'Desktop imports sessions created by another client.' },
      async (context) => {
        const { product, model, idleSessionsReleased } = context;
        const terminal = await occupyImportedSession(context, 'Check the crates.', 'Check the road.', 'Clear.', 'Here now.');
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        await product.takeOver({ refusedBecause: REPLYING });
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        model.hold('route').release();
        await terminal.waitIdle();
        await idleSessionsReleased();
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        expect(model.requests('main').at(-1)?.userTextsSinceReply).toEqual(['Are you there?']);
      },
    ),
    'sends the message once the other terminal is idle and hands the session over': {
      ...TERMINAL_AND_WEB,
      run: async (context) => {
        const { product, model, idleSessionsReleased } = context;
        const terminal = await busyTerminal(context);
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        model.hold('busy').release();
        await terminal.waitIdle();
        await idleSessionsReleased();
        model.script(say('Here now.'));
        await product.takeOver();
        await product.waitIdle();
        await product.expectReply('Here now.');
        expect(model.requests('main').at(-1)?.userTextsSinceReply).toEqual(['Are you there?']);
      },
    },
    'reads why the other terminal refuses, and finds the message back in the input': {
      ...TERMINAL_AND_WEB,
      run: async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        await product.takeOver({ refusedBecause: REPLYING });
        await product.expectComposer('Are you there?');
        model.hold('busy').release();
        await terminal.waitIdle();
        expect(model.requests('main')).toHaveLength(2);
      },
    },
  },
  negative: {
    'fails without a "Session still in use" prompt to answer': {
      run: async ({ product }) => {
        await expect(product.takeOver()).rejects.toThrow('call sendWhileInUse() and retryStillInUse() first');
        await product.expectComposer('');
      },
    },
    'fails when the other terminal refuses although the scenario expects the session': {
      ...TERMINAL_AND_WEB,
      run: async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        await expect(product.takeOver()).rejects.toThrow('did not get the session, so "Are you there?" was not sent');
        model.hold('busy').release();
        await terminal.waitIdle();
      },
    },
    'fails when the refusal names another reason': {
      ...TERMINAL_AND_WEB,
      run: async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        await expect(product.takeOver({ refusedBecause: 'is compacting' })).rejects.toThrow('"is compacting"');
        model.hold('busy').release();
        await terminal.waitIdle();
      },
    },
    'fails when the other terminal hands over without asking about the command the scenario names': {
      ...TERMINAL_AND_WEB,
      run: async (context) => {
        const { product, model, idleSessionsReleased } = context;
        const terminal = await busyTerminal(context);
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        model.hold('busy').release();
        await terminal.waitIdle();
        await idleSessionsReleased();
        model.script(say('Here now.'));
        await expect(product.takeOver({ stopsTasks: ['watch the door'] })).rejects.toThrow('to ask before it stops ["watch the door"], but it did not');
        await product.waitIdle();
        await product.expectReply('Here now.');
      },
    },
    'fails when the product lists another command than the scenario names': {
      ...TERMINAL_AND_WEB,
      run: async ({ product, model, workspace, secondTerminal, idleSessionsReleased }) => {
        model.script(
          say('Ready.'),
          bash({ command: 'while [ ! -f go ]; do sleep 0.1; done', description: 'watch the gate', run_in_background: true }),
          say('Watching.'),
          say('Someone came in.'),
        );
        const terminal = await secondTerminal();
        await terminal.send('Get ready.');
        await terminal.waitIdle();
        await idleSessionsReleased();
        await product.restart();
        await product.expectTranscript('Ready.');
        await idleSessionsReleased();
        await terminal.send('Watch the gate.');
        await terminal.approve();
        await terminal.waitIdle();
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.retryStillInUse();
        await expect(product.takeOver({ keepsTasks: ['watch the door'] })).rejects.toThrow('to list ["watch the door"] as background tasks to stop, but it lists');
        await product.expectComposer('Are you there?');
        await workspace.write('go', '');
        await terminal.expectReply('Someone came in.');
        await terminal.waitIdle();
      },
    },
  },
});
