import { held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'clears a half-typed message with the first Ctrl+C while the turn goes on, and stops the turn with the next one',
  { except: { desktop: 'Ctrl+C is the terminal key; the desktop app stops a turn with Esc or its button.', web: 'Ctrl+C is the terminal key; the page stops a turn with Esc or its button.', acp: 'The editor owns the input box and its keys.' } },
  async ({ product, model }) => {
    const prompt = 'Compare the two designs.';
    const draft = 'Actually forget the second one.';
    model.script(held('comparing', say(['The first design ', 'is simpler, ', 'and the second scales.']), 2), say('Both designs are still open.'));

    await product.send(prompt);
    const comparing = model.hold('comparing');
    await comparing.reached();
    await product.discardDraft(draft);
    await product.expectComposer('');
    await product.expectReply('The first design is simpler,');
    expect(model.requests('main').map((request) => request.state), '第一次 Ctrl+C 只清草稿，回合还在请求模型').toEqual(['held']);
    await product.interrupt();
    await product.waitIdle();
    comparing.release();
    await product.expectStopped();
    await product.expectAbsent('and the second scales.');
    expect(model.requests('main').map((request) => request.state), '输入框空着时，Ctrl+C 停止回合').toEqual(['aborted']);

    await product.send('Which one did we pick?');
    await product.waitIdle();
    await product.expectReply('Both designs are still open.');
    expect(model.requests('main').flatMap((request) => request.texts('user')).join('\n'), '清掉的草稿没有发给模型').not.toContain(draft);
  },
);
