import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

selfTest('relaunch', {
  positive: {
    'reopens the session with the command the terminal UI printed when it quit': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'), say('The second answer.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.relaunch('printed-resume-command');
        await product.expectTranscript('Ask the first question.');
        await product.send('Ask the second question.');
        await product.waitIdle();
        await product.expectReply('The second answer.');
        expect(model.requests('main')[1]?.texts('user'), '照退出提示重开后，请求带着重开前的提问').toContain('Ask the first question.');
      },
    },
    'reopens the session with the printed command after it wrapped in a narrow terminal': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'), say('The second answer.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.resize('narrow');
        await product.relaunch('printed-resume-command');
        await product.expectTranscript('Ask the first question.');
        await product.send('Ask the second question.');
        await product.waitIdle();
        await product.expectReply('The second answer.');
        expect(model.requests('main')[1]?.texts('user'), '窄终端里照折行的退出提示重开后，请求带着重开前的提问').toContain('Ask the first question.');
      },
    },
    'picks an earlier session in the picker kimi -S shows': {
      run: async ({ product, model }) => {
        model.script(say('About the parser.'), say('About the lexer.'), say('More about the parser.'));
        await product.send('Describe the parser.');
        await product.waitIdle();
        await product.newSession();
        await product.send('Describe the lexer.');
        await product.waitIdle();
        await product.relaunch({ pick: 'Describe the parser.' });
        await product.expectTranscript('Describe the parser.');
        await product.send('Tell me more.');
        await product.waitIdle();
        await product.expectReply('More about the parser.');
        const texts = model.requests('main')[2]?.texts('user') ?? [];
        expect(texts, '选中的会话接着聊，请求带着它自己的提问').toContain('Describe the parser.');
        expect(texts, '请求里没有另一个会话的提问').not.toContain('Describe the lexer.');
      },
    },
  },
  negative: {
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished after all.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.relaunch('printed-resume-command'), '回合还在跑时不能退出重开').rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished after all.');
      },
    },
  },
});
