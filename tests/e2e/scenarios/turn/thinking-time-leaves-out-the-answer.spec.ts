import { held, paced, say, think } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

scenario(
  'shows how long the model thought without the time it took to write the answer, while it thinks, after the reply and after a restart',
  {
    except: {
      tui: 'The terminal UI times the thinking with its own clock while it streams and shows no time for it after a restart.',
      acp: 'ACP sends the text of the thinking without how long it took.',
    },
  },
  async ({ product, model }) => {
    const beginning = 'The build compiles the packages first.';
    const rest = [' Then it bundles the app.', ' Then it signs the bundle.', ' Then it uploads it.'];
    model.script(held('thinking', paced(2_000, think(['Look at the scripts. ', 'Compare the steps.'], say([beginning, ...rest]))), 1));

    const sent = Date.now();
    await product.send('How does the build work?');
    await product.expectThinkingTime({ running: true, atLeast: 2 });
    model.hold('thinking').release();
    await product.expectReply(beginning);
    const thought = { atLeast: 2, atMost: Math.ceil((Date.now() - sent) / 1_000) };
    await product.waitIdle();
    await product.expectThinkingTime(thought);

    await product.restart();
    await product.expectThinkingTime(thought);

    // The model thinks before this answer too, so the newest time on the page is the one of the new thinking.
    model.script(paced(1_500, think(['Look at the test job. ', 'Compare the order.'], say('The tests run after the bundle is signed.'))));
    const again = Date.now();
    await product.send('When do the tests run?');
    await product.waitIdle();
    await product.expectReply('The tests run after the bundle is signed.');
    await product.expectThinkingTime({ atLeast: 1, atMost: Math.ceil((Date.now() - again) / 1_000) });
  },
);
