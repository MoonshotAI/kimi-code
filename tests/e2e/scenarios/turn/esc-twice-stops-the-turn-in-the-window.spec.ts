import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'stops a running turn when the user presses Esc twice in the message input, and takes the next message',
  {
    except: { tui: 'The terminal UI has its own keys, which approve() and stop() already press.', acp: 'The editor owns the keyboard.' },
  },
  async ({ product, model }) => {
    model.script(held('long', say(['Starting the long answer. ', 'The end of the long answer.']), 1), say('Here is the short answer.'));

    await product.send('Explain everything.');
    await model.hold('long').reached();
    await product.expectTranscript('Starting the long answer.');
    await product.stopByKey();
    await product.expectStopped();

    await product.send('Keep it short.');
    await product.waitIdle();
    await product.expectReply('Here is the short answer.');
    await product.expectAbsent('The end of the long answer.');
    expect(model.requests('main')[1]?.userTextsSinceReply.join('\n'), '停止后发的消息交给了模型').toContain('Keep it short.');
  },
);
