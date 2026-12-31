import { bash, held, read, say } from '@moonshot-ai/testkit/model';

import { editSavedSession, expect, selfTest } from '../support/scenario';

const COMMAND = 'echo $((40 + 2))';

const holdsReply = (record: string, reply: string): boolean => record.includes('"content.part"') && record.includes(JSON.stringify(reply));

selfTest('restart', {
  positive: {
    'reopens the same conversation and keeps it going': {
      run: async ({ product, model }) => {
        model.script(say('The first answer.'), say('The second answer.'));
        await product.send('Ask the first question.');
        await product.waitIdle();
        await product.restart();
        await product.expectTranscript('Ask the first question.');
        await product.expectTranscript('The first answer.');
        expect(model.requests('main')).toHaveLength(1);
        await product.send('Ask the second question.');
        await product.waitIdle();
        await product.expectReply('The second answer.');
        expect(model.requests('main')[1]?.texts('user')).toContain('Ask the first question.');
      },
    },
    'lets the latest-turn checks read the last turn restored from before the restart': {
      run: async ({ product, model }) => {
        model.script(bash(COMMAND), say('It printed forty-two.'));
        await product.send('Print forty-two.');
        await product.approve();
        await product.waitIdle();
        await product.restart();
        await product.expectTool({ name: 'Bash', target: COMMAND, status: 'done', output: '42' });
        await product.expectReply('It printed forty-two.');
        await product.expectAbsent('It printed forty-three.');
      },
    },
    'reopens a product that has not had a turn yet': {
      run: async ({ product, model }) => {
        await product.restart();
        model.script(say('Hello after a quiet restart.'));
        await product.send('Say hello.');
        await product.waitIdle();
        await product.expectReply('Hello after a quiet restart.');
      },
    },
  },
  negative: {
    'fails while a turn is running': {
      run: async ({ product, model }) => {
        model.script(held('busy', say('Finished after all.'), 1));
        await product.send('Take your time.');
        await model.hold('busy').reached();
        await expect(product.restart()).rejects.toThrow('needs an idle product');
        model.hold('busy').release();
        await product.waitIdle();
        await product.expectReply('Finished after all.');
      },
    },
    'does not take a reply of an earlier restored turn for the latest one': {
      run: async ({ product, model }) => {
        model.script(say('The earlier answer.'), say('The later answer.'));
        await product.send('Ask the earlier question.');
        await product.waitIdle();
        await product.send('Ask the later question.');
        await product.waitIdle();
        await product.restart();
        await expect(product.expectReply('The earlier answer.')).rejects.toThrow('The earlier answer.');
        await product.expectReply('The later answer.');
        await product.expectTranscript('The earlier answer.');
      },
    },
    'fails when the last reply is gone after the restart': {
      run: async ({ product, model, workspace }) => {
        model.script(say('The earlier answer.'), say('The later answer.'));
        await product.send('Ask the earlier question.');
        await product.waitIdle();
        await product.send('Ask the later question.');
        await product.waitIdle();
        await editSavedSession(workspace, 2, (record) => (holdsReply(record, 'The later answer.') ? [] : [record]));
        await expect(product.restart()).rejects.toThrow('the user saw the reply "The later answer." before closing');
        await product.expectTranscript('The earlier answer.');
      },
    },
    'fails when an earlier reply comes back twice': {
      run: async ({ product, model, workspace }) => {
        model.script(say('The earlier answer.'), say('The later answer.'));
        await product.send('Ask the earlier question.');
        await product.waitIdle();
        await product.send('Ask the later question.');
        await product.waitIdle();
        const again = (record: string): string => record.replace(/"uuid":"[^"]+"/, '"uuid":"00000000-0000-4000-8000-000000000000"').replace(/"block":\d+/, '"block":9');
        await editSavedSession(workspace, 2, (record) => (holdsReply(record, 'The earlier answer.') ? [record, again(record)] : [record]));
        await expect(product.restart()).rejects.toThrow('the user saw the reply "The earlier answer." before closing');
        await product.expectReply('The later answer.');
      },
    },
    'fails when the restart loses the tools a turn used': {
      run: async ({ product, model, workspace }) => {
        await workspace.write('launch.txt', 'Launch on Friday.\n');
        model.script(read('launch.txt'), say('The launch is on Friday.'));
        await product.send('When is the launch?');
        await product.waitIdle();
        await editSavedSession(workspace, 1, (record) => (record.includes('"type":"tool.call"') || record.includes('"type":"tool.result"') ? [] : [record]));
        await expect(product.restart()).rejects.toThrow('the user saw the tools');
        await product.expectReply('The launch is on Friday.');
      },
    },
  },
});
