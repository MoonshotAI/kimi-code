import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'folds a paste of many lines into one placeholder that a single key steps over or deletes, and sends the model the pasted text in full',
  {
    onlyOn: ['tui'],
    reason: 'The placeholder in the input text is how the terminal UI folds a paste; Desktop and Web fold it from a browser paste event into a block of their own, and an ACP editor keeps its own input.',
    exceptPlatforms: { win32: 'The driver cannot read where the hidden terminal cursor stands in the Windows console.' },
  },
  async ({ product, model }) => {
    const parts = Array.from({ length: 12 }, (_, index) => `part ${index + 1}, bin ${(index + 1) * 7}`).join('\n');
    const mistake = Array.from({ length: 14 }, (_, index) => `old part ${index + 1}`).join('\n');
    const folded = '[paste #1 +12 lines]';
    const prompt = `Pack just ${parts} today`;
    model.script(say('Packing twelve parts.'));

    await product.typeInComposer('Pack ');
    await product.pasteBlock(parts);
    await product.typeInComposer(' today');
    await product.expectComposer(`Pack ${folded} today`);

    await product.pressInComposer('left', ' today'.length);
    await product.expectCaret({ before: `Pack ${folded}`, after: ' today' });
    await product.pressInComposer('left');
    await product.expectCaret({ before: 'Pack ', after: `${folded} today` });
    await product.typeInComposer('just ');
    await product.pressInComposer('right');
    await product.expectCaret({ before: `Pack just ${folded}`, after: ' today' });

    await product.pressInComposer('right', ' today'.length);
    await product.pasteBlock(mistake);
    await product.pressInComposer('backspace');
    await product.expectComposer(`Pack just ${folded} today`);

    await product.submit(prompt);
    await product.waitIdle();
    await product.expectReply('Packing twelve parts.');
    const requests = model.requests('main');
    expect(requests, '折叠的粘贴只发一次').toHaveLength(1);
    expect(requests[0]?.userTextsSinceReply, '模型收到占位背后的完整原文，删掉的那次粘贴不在里面').toEqual([prompt]);
  },
);
