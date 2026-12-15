import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'reads a config file saved with a byte order mark and CRLF line endings, as Windows Notepad saves it, including its first line',
  {
    config: { defaultModel: 'backup', models: { backup: { provider: 'testkit', model: 'testkit-backup', maxContextSize: 262_144 } } },
    configFile: { bom: true, lineEndings: 'crlf' },
  },
  async ({ product, model }) => {
    model.script(say('The notepad config was read.'));

    await product.send('Which model answers?');
    await product.waitIdle();
    await product.expectReply('The notepad config was read.');

    expect(model.requests('main').map((request) => request.view.model), '配置文件第一行 default_model 指定的模型回答了，字节顺序标记没有让第一行失效').toEqual(['testkit-backup']);
  },
);
