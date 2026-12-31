import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const PROMPT = 'Start the first answer.';
const ORDER_FILE = '.kimi-code/skills/pack-order/SKILL.md';
const ORDER = '---\nname: pack-order\ndescription: Pack an order.\n---\n\nThe user typed [$ARGUMENTS].\n';
const ARGS = '"two crates" USD';
const BODY = 'The user typed ["two crates" USD].';

selfTest('queueSkill', {
  positive: {
    'holds the skill while the turn runs, then hands it to the model with its arguments': {
      workspace: { [ORDER_FILE]: ORDER },
      run: async ({ product, model }) => {
        model.script(held('first', say(['Working on the ', 'first answer.']), 1), say('Packed.'));
        await product.send(PROMPT);
        await model.hold('first').reached();
        await product.queueSkill('pack-order', ARGS);
        expect(model.requests('main')).toHaveLength(1);
        model.hold('first').release();
        await product.waitIdle();
        const requests = model.requests('main');
        expect(requests).toHaveLength(2);
        expect(requests[1]?.userTextsSinceReply.join('\n')).toContain(BODY);
        await product.expectReply('Packed.');
      },
    },
  },
  negative: {
    'fails when no turn is running': {
      workspace: { [ORDER_FILE]: ORDER },
      run: async ({ product, model }) => {
        await expect(product.queueSkill('pack-order', ARGS)).rejects.toThrow('needs a running turn');
        model.script(say('Nothing was queued.'));
        await product.send(PROMPT);
        await product.waitIdle();
        expect(model.requests('main').map((request) => request.userTextsSinceReply)).toEqual([[PROMPT]]);
        await product.expectReply('Nothing was queued.');
      },
    },
    'fails for arguments the user cannot type on one line': {
      workspace: { [ORDER_FILE]: ORDER },
      run: async ({ product, model }) => {
        model.script(say('Nothing was queued.'));
        await expect(product.queueSkill('pack-order', 'two\ncrates')).rejects.toThrow('queueSkill() takes the arguments');
        await product.send(PROMPT);
        await product.waitIdle();
        await product.expectReply('Nothing was queued.');
      },
    },
  },
});
