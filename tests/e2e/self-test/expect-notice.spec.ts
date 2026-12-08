import { httpError, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

const BROKEN_PERMISSION = { config: { extra: { permission: { rules: 'deny everything' } } } };
const CONFIG_WARNINGS_ONLY_ON_TUI = 'Desktop, Web and ACP do not show ordinary config warnings as notices; TUI prints them in the transcript.';
const NO_CONFIG_WARNINGS_OVER_ACP = 'The ACP server sends no config warnings to the editor; its notices only carry model retry progress.';
const RETRY_PROGRESS_ONLY_OVER_ACP = 'This case reads retry progress, which only ACP reports as a live notice.';
const ACP_TURN_ENDS_WITHOUT_NOTICE = 'This case checks how the ACP driver fails once the turn ends without the notice; the other surfaces are checked by the config-warning cases.';

selfTest('expectNotice', {
  positive: {
    'reads the warning about a config section that was invalid before the product started': selfTestCase(
      { ...BROKEN_PERMISSION, onlyOn: ['tui'], reason: CONFIG_WARNINGS_ONLY_ON_TUI },
      async ({ product, model }) => {
        model.script(say('Still answering.'));
        await product.expectNotice('Ignored invalid config section [permission]: rules[0]');
        await product.send('Are you still there?');
        await product.waitIdle();
        await product.expectReply('Still answering.');
      },
    ),
    'reads the warning about a config section the user broke while the product was open': selfTestCase(
      { onlyOn: ['tui'], reason: CONFIG_WARNINGS_ONLY_ON_TUI },
      async ({ product, model, configure }) => {
        model.script(say('First answer.'));
        await product.send('Answer once.');
        await product.waitIdle();
        await product.expectReply('First answer.');
        await configure((config) => ({ ...config, extra: { ...config.extra, loop_control: { max_steps_per_turn: 'many' } } }));
        await product.reload();
        await product.expectNotice('Ignored invalid config section [loop_control]: max_steps_per_turn');
      },
    ),
    'reads the undo confirmation toast': selfTestCase(
      { onlyOn: ['desktop', 'web'], reason: 'Only Desktop and Web show an undo confirmation toast; TUI restores the composer without one.' },
      async ({ product, model }) => {
        model.script(say('The first answer.'), say('The second answer.'), say('The second answer, once more.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.send('Ask the second question.');
        await product.waitIdle();
        await product.undo();
        await product.expectNotice('Undone — the message is back in the composer');
        await product.submit('Ask the second question.');
        await product.waitIdle();
        await product.expectReply('The second answer, once more.');
      },
    ),
    'finds retry progress in a live notice': selfTestCase(
      { onlyOn: ['acp'], reason: RETRY_PROGRESS_ONLY_OVER_ACP },
      async ({ product, model }) => {
        model.script(
          httpError(503, { message: 'The example service is not ready yet.', retryAfterSeconds: 1 }),
          say('The project is on track.'),
        );
        await product.send('Summarise the project status.');
        await product.expectNotice('Model request failed; retrying (attempt 2)');
        await product.waitIdle();
        await product.expectNotice('The example service is not ready yet.');
        await product.expectReply('The project is on track.');
      },
    ),
  },
  negative: {
    'fails when no notice shows the text': selfTestCase({ except: { acp: NO_CONFIG_WARNINGS_OVER_ACP } }, async ({ product, model }) => {
      model.script(say('Nothing to warn about.'));
      await product.send('Is the config fine?');
      await product.waitIdle();
      await expect(product.expectNotice('Ignored invalid config section')).rejects.toThrow('found no notice');
      await product.expectReply('Nothing to warn about.');
    }),
    'does not take a user message for a notice': selfTestCase({ except: { acp: NO_CONFIG_WARNINGS_OVER_ACP } }, async ({ product, model }) => {
      model.script(say('Read it.'));
      await product.send('Ignored invalid config section, said nobody.');
      await product.waitIdle();
      await expect(product.expectNotice('Ignored invalid config section')).rejects.toThrow('found no notice');
      await product.expectReply('Read it.');
    }),
    'fails when no live notice contains the text': selfTestCase(
      { onlyOn: ['acp'], reason: ACP_TURN_ENDS_WITHOUT_NOTICE },
      async ({ product, model }) => {
        model.script(say('The sky is blue.'));
        await product.send('What colour is the sky?');
        await product.waitIdle();
        await expect(product.expectNotice('The example service is not ready yet.')).rejects.toThrow('did not find');
        await product.expectReply('The sky is blue.');
      },
    ),
  },
});
