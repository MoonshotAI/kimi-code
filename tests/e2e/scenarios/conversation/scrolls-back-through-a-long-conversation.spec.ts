import { say } from '@moonshot-ai/testkit/model';

import { scenario } from '../../support/scenario';

const page = (n: number): string => [`Part ${n} begins.`, ...Array.from({ length: 6 + ((n * 7) % 23) }, (_, line) => `Line ${line + 1} of part ${n}: the travellers cross another valley, meet a stranger at the inn and argue about the map until the lamp goes out.`), `Part ${n} ends.`].join('\n\n');

scenario(
  'scrolls back through a long conversation to its first message without being thrown to another place',
  { onlyOn: ['web'], reason: 'The jump this guards against came from Safari, and only the web interface opens in it.' },
  async ({ product, model }) => {
    for (let n = 1; n <= 12; n++) {
      model.script(say(page(n)));
      await product.send(`Tell part ${n}.`);
      await product.waitIdle();
    }
    await product.expectTranscript('Part 1 begins.');
    await product.expectTranscript('Part 6 ends.');
  },
);
