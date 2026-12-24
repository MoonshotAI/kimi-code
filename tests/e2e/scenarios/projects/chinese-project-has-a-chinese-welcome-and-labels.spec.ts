import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'with the interface in Chinese, a new project greets the user and labels its panel in Chinese',
  { onlyOn: ['desktop', 'web'], reason: 'Projects exist only in the app.' },
  async ({ product, model }) => {
    await product.switchLanguage('简体中文');
    await product.startChineseProject('星图阅读器');
    await product.switchLanguage('English');
    await product.expectProjects(['星图阅读器']);
    model.script(say('准备好了。'));
    await product.send('准备好了吗？');
    await product.expectReply('准备好了。');
    expect(model.requests('main')[0]?.rawBody, '默认角色也是中文').not.toContain('For work that changes code.');
  },
);
