import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'typing over or deleting a mouse selection in the input changes just the selected words, and the model receives the text the user then sees',
  {
    onlyOn: ['tui'],
    reason: 'Only the new fullscreen renderer of the terminal UI edits the text the mouse selects; Desktop and Web leave that to the browser, and an ACP editor keeps its own input.',
    exceptPlatforms: { win32: 'Beside a selection the driver cannot tell the cursor the input box draws from the selected cells, and the Windows console does not report the terminal cursor.' },
    copyOnSelect: false,
  },
  async ({ product, model }) => {
    const edited = 'Ship the red crate and the green crate on Monday.';
    model.script(say('Shipping both crates.'));

    await product.typeInComposer('Ship the blue crate and the green crate on Monday morning.');
    await product.selectInComposer('blue');
    await product.typeInComposer('red');
    await product.expectComposer('Ship the red crate and the green crate on Monday morning.');
    await product.expectCaret({ before: 'Ship the red', after: ' crate and the green crate on Monday morning.' });

    await product.selectInComposer(' morning');
    await product.pressInComposer('backspace');
    await product.expectComposer(edited);

    await product.submit(edited);
    await product.waitIdle();
    await product.expectReply('Shipping both crates.');
    const requests = model.requests('main');
    expect(requests, '改完只发一次').toHaveLength(1);
    expect(requests[0]?.userTextsSinceReply, '模型收到的就是改完后输入框里的那句话').toEqual([edited]);
  },
);
