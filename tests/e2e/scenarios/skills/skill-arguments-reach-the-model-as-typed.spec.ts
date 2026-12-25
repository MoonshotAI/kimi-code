import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const QUOTE = '---\nname: quote\ndescription: Quote a price.\n---\n\nFirst [$0], second [$1], indexed [$ARGUMENTS[0]], everything [$ARGUMENTS].\n';
const INVOICE = '---\nname: invoice\ndescription: Write an invoice.\narguments: [item, currency]\n---\n\nItem [$item] in [$currency].\n';

const PILL_SHIFTS_ARGUMENTS = 'Known product issue 281: a skill picked from the slash menu sends its own link as the first argument, so every argument the user types moves one place. Remove this exception with the fix.';

const USES = [
  { skill: 'quote', args: '"budget $5" USD', body: 'First [budget $5], second [USD], indexed [budget $5], everything ["budget $5" USD].' },
  { skill: 'quote', args: '"R&D $& $$ $1" EUR', body: 'First [R&D $& $$ $1], second [EUR], indexed [R&D $& $$ $1], everything ["R&D $& $$ $1" EUR].' },
  { skill: 'invoice', args: '"paint $currency $ARGUMENTS" CNY', body: 'Item [paint $currency $ARGUMENTS] in [CNY].' },
] as const;

scenario(
  'gives the model the arguments of a skill exactly as the user typed them, with quoted words kept together and amounts like $5 left alone',
  {
    workspace: { '.kimi-code/skills/quote/SKILL.md': QUOTE, '.kimi-code/skills/invoice/SKILL.md': INVOICE },
    except: {
      web: PILL_SHIFTS_ARGUMENTS,
      desktop: PILL_SHIFTS_ARGUMENTS,
    },
  },
  async ({ product, model }) => {
    model.script(say('Ready.'), ...USES.map((_use, index) => say(`Done with order ${index + 1}.`)));
    await product.send('Are you ready?');
    await product.waitIdle();
    await product.expectReply('Ready.');

    for (const [index, use] of USES.entries()) {
      await product.useSkill(use.skill, use.args);
      await product.waitIdle();
      await product.expectReply(`Done with order ${index + 1}.`);
      const request = model.requests('main')[index + 1];
      expect(request?.userTextsSinceReply.join('\n'), `模型收到的技能正文里，参数 ${use.args} 原样填入`).toContain(use.body);
    }
    expect(model.requests('main'), '每次使用技能只请求模型一次').toHaveLength(USES.length + 1);
  },
);
