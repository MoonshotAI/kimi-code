import { say } from '@moonshot-ai/testkit/model';

import { busyTerminal, expect, selfTest } from '../support/scenario';

const TUI_ONLY = {
  onlyOn: ['tui'],
  reason: 'Windows return the draft and show the read-only banner without a confirmation dialog to cancel.',
} as const;

selfTest('cancelBusySend', {
  positive: {
    'closes the single occupied prompt with Escape and keeps the draft without disturbing the holder': {
      ...TUI_ONLY,
      run: async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        model.script(say('Here now.'));
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.cancelBusySend();
        await product.expectComposer('Are you there?');
        expect(model.requests('main'), '取消占用提示后没有发出新请求').toHaveLength(2);
        model.hold('busy').release();
        await terminal.waitIdle();
        await terminal.exit();
        await expect(product.takeOver()).rejects.toThrow('call sendWhileInUse() first');
        await product.submit('Are you there?');
        await product.waitIdle();
        await product.expectReply('Here now.');
        expect(model.requests('main').at(-1)?.userTextsSinceReply, '对方退出后手动发送原草稿一次').toEqual(['Are you there?']);
      },
    },
  },
  negative: {
    'refuses to cancel when no occupied prompt is open': {
      ...TUI_ONLY,
      run: async ({ product, model }) => {
        await expect(product.cancelBusySend()).rejects.toThrow('needs sendWhileInUse() first');
        await product.expectComposer('');
        expect(model.requests('main'), '没有占用提示时取消不会发请求').toHaveLength(0);
      },
    },
    'refuses to cancel after the prompt was already answered': {
      ...TUI_ONLY,
      run: async (context) => {
        const { product, model } = context;
        const terminal = await busyTerminal(context);
        model.script(say('Here now.'));
        await product.sendWhileInUse('Are you there?', 'Kimi Code CLI');
        await product.cancelBusySend();
        await expect(product.cancelBusySend()).rejects.toThrow('needs sendWhileInUse() first');
        model.hold('busy').release();
        await terminal.waitIdle();
      },
    },
  },
});
