import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'scrolls a draft taller than the input with the cursor while the user writes and moves through it, and sends the model every line',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI scrolls the draft and places the cursor of the terminal itself; Desktop and Web leave both to the browser, and an ACP editor keeps its own input.',
    exceptPlatforms: { win32: 'The driver cannot read where the hidden terminal cursor stands in the Windows console.' },
  },
  async ({ product, model }) => {
    const steps = Array.from({ length: 18 }, (_, index) => `Step ${String(index + 1).padStart(2, '0')}: check a crate.`);
    const first = steps[0]!;
    const last = steps.at(-1)!;
    const edited = [`${first} Start here.`, ...steps.slice(1, -1), `${last} Then stop.`].join('\n');
    model.script(say('Eighteen steps noted.'));

    await product.typeInComposer(steps.join('\n'));
    await product.expectCaret({ before: last, after: '', outOfView: first });

    await product.pressInComposer('up', steps.length - 1);
    await product.expectCaret({ before: first, after: '', outOfView: last });
    await product.typeInComposer(' Start here.');

    await product.pressInComposer('down', steps.length - 1);
    await product.expectCaret({ before: last, after: '', outOfView: first });
    await product.typeInComposer(' Then stop.');

    await product.submit(edited);
    await product.waitIdle();
    await product.expectReply('Eighteen steps noted.');
    const requests = model.requests('main');
    expect(requests, '长草稿只发一次').toHaveLength(1);
    expect(requests[0]?.userTextsSinceReply, '滚出输入框的行也原样交给模型').toEqual([edited]);
  },
);
