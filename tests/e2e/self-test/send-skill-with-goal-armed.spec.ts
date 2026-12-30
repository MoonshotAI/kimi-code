import { held, say } from '@moonshot-ai/testkit/model';

import { expect, selfTest } from '../support/scenario';

const QUOTE = '---\nname: quote\ndescription: Quote a price.\n---\n\nEverything [$ARGUMENTS].\n';
const PROMPT = 'Start the first answer.';

selfTest('sendSkillWithGoalArmed', {
  positive: {
    'picks goal mode during the turn and hands the typed skill command to the product': {
      workspace: { '.kimi-code/skills/quote/SKILL.md': QUOTE },
      run: async ({ product, model }) => {
        model.script(held('first', say(['Working on the ', 'first answer.']), 1), say('Quoted.'));
        await product.send(PROMPT);
        await model.hold('first').reached();
        await product.sendSkillWithGoalArmed('quote', 'USD');
        await product.expectComposer('');
        model.hold('first').release();
        await product.waitIdle();
        await product.expectReply('Quoted.');
        expect(model.requests('main')[1]?.userTextsSinceReply.join('\n')).toContain('Everything [USD].');
      },
    },
  },
  negative: {
    'fails when no turn is running': {
      run: async ({ product, model }) => {
        await expect(product.sendSkillWithGoalArmed('quote', 'USD')).rejects.toThrow('needs a running turn');
        model.script(say('Nothing was sent.'));
        await product.send(PROMPT);
        await product.waitIdle();
        await product.expectReply('Nothing was sent.');
      },
    },
    'fails for arguments the user cannot type on one line': {
      run: async ({ product, model }) => {
        model.script(say('Nothing was sent.'));
        await expect(product.sendSkillWithGoalArmed('quote', 'one\ntwo')).rejects.toThrow('sendSkillWithGoalArmed()');
        await product.send(PROMPT);
        await product.waitIdle();
        await product.expectReply('Nothing was sent.');
      },
    },
  },
});
