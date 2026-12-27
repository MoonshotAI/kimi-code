import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest, selfTestCase } from '../support/scenario';

selfTest('send', {
  positive: {
    'shows the user message and delivers the same text to the model': {
      run: async ({ product, model }) => {
        model.script(say('Received.'));
        await product.send('Tell me that you received this.');
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.firstUserText)).toEqual(['Tell me that you received this.']);
        await product.expectReply('Received.');
      },
    },
    'shows a prompt typed in Chinese and delivers the same text to the model': {
      run: async ({ product, model }) => {
        model.script(say('收到了。'));
        await product.send('请确认你收到了这条消息。');
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.firstUserText)).toEqual(['请确认你收到了这条消息。']);
        await product.expectTranscript('请确认你收到了这条消息。');
        await product.expectReply('收到了。');
      },
    },
    'delivers a prompt of several lines, with a blank line and indented lines, to the model as typed': {
      run: async ({ product, model }) => {
        const prompt = ['Plan the release:', '', '  - tag the build', '  - publish the notes', 'Then report back.'].join('\n');
        model.script(say('Planned.'));
        await product.send(prompt);
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.firstUserText)).toEqual([prompt]);
        await product.expectReply('Planned.');
      },
    },
    'tells a repeated long prompt, which the line pinned at the top cuts short, from the earlier one after a long answer': {
      run: async ({ product, model }) => {
        const prompt = `Answer me, and ${'take your time over every part of it, '.repeat(5)}then answer.`;
        const long = Array.from({ length: 80 }, (_, index) => `Paragraph number ${index + 1}.`).join('\n\n');
        model.script(say(long), say('Second answer.'));
        await product.send(prompt);
        await product.waitIdle();
        await product.expectReply('Paragraph number 80.');
        await product.send(prompt);
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(2);
        await product.expectReply('Second answer.');
      },
    },
    'tells a repeated prompt from the earlier one after a long answer': {
      run: async ({ product, model }) => {
        const long = Array.from({ length: 80 }, (_, index) => `Paragraph number ${index + 1}.`).join('\n\n');
        model.script(say(long), say('Second answer.'));
        await product.send('Answer me.');
        await product.waitIdle();
        await product.expectReply('Paragraph number 80.');
        await product.send('Answer me.');
        await product.waitIdle();
        expect(model.requests('main')).toHaveLength(2);
        await product.expectReply('Second answer.');
      },
    },
  },
  negative: {
    'refuses to type over a prompt already in the input': selfTestCase(
      { except: { acp: "An editor keeps its own input, so an ACP prompt never lands on top of the user's text." } },
      async ({ product, model }) => {
        model.script(say('Answered.'));
        await product.send('The prompt that undo brings back.');
        await product.waitIdle();
        await product.undo();
        await expect(product.send('A new prompt.')).rejects.toThrow('needs an empty');
        await product.expectComposer('The prompt that undo brings back.');
      },
    ),
    'refuses a prompt that the product would read as a command': {
      run: async ({ product, model }) => {
        await expect(product.send('/help')).rejects.toThrow('cannot take a prompt that starts with');
        await expect(product.send('!ls')).rejects.toThrow('cannot take a prompt that starts with');
        await expect(product.send('@a.txt')).rejects.toThrow('cannot take a prompt that starts with');
        await expect(product.send('A line with spaces at its end  \nand a second line')).rejects.toThrow('end without spaces');
        await expect(product.send('A line ended the Windows way\r\nand a second line')).rejects.toThrow('end without spaces');
        await expect(product.send('Ends with a backslash \\')).rejects.toThrow('cannot end with a backslash');
        model.script(say('Still here.'));
        await product.send('Are you still there?');
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.firstUserText)).toEqual(['Are you still there?']);
        await product.expectReply('Still here.');
      },
    },
    'keeps a follow-up busy when its reply quotes the preceding hook refusal': selfTestCase(
      {
        onlyOn: ['tui'],
        reason: 'The terminal shows hook outcomes in the transcript alongside assistant replies.',
        config: {
          hooks: [{
            event: 'UserPromptSubmit',
            matcher: 'Remove logs',
            command: `node -e "console.log(JSON.stringify({hookSpecificOutput:{permissionDecision:'deny',permissionDecisionReason:'Keep the logs.'}}))"`,
          }],
        },
      },
      async ({ product, model }) => {
        const notice = 'Turn stopped: prompt hook blocked the request.';
        const next = 'Quote the notice, then explain it.';
        model.script(held('quote', say([`UserPromptSubmit hook blocked\n\nKeep the logs.\n\n${notice}`, ' The files are safe.']), 1));
        await product.send('Remove logs.');
        await product.waitIdle();
        await product.send(next);
        await model.hold('quote').reached();
        try {
          await product.expectReply(notice);
          await expect(product.send('Another question.')).rejects.toThrow('needs an idle product');
        } finally {
          model.hold('quote').release();
        }
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.userTextsSinceReply)).toEqual([[next]]);
        await product.expectReply('The files are safe.');
      },
    ),
    'refuses to send while a turn is still running': {
      run: async ({ product, model }) => {
        model.script(held('reply', say('First answer.')));
        await product.send('Answer slowly.');
        await model.hold('reply').reached();
        await expect(product.send('Second prompt.')).rejects.toThrow('needs an idle product');
        model.hold('reply').release();
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.firstUserText)).toEqual(['Answer slowly.']);
        await product.expectReply('First answer.');
      },
    },
  },
});
