import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const reviewer = '---\nname: reviewer\ndescription: Reviews changes.\ntools: [Read]\n---\nYou only review code and never edit it.\n';

scenario(
  'answers as the agent of the file given with --agent-file, also after reopening the session',
  {
    onlyOn: ['tui'],
    reason: 'Only the terminal UI is started from a shell with command-line arguments.',
    args: ['--agent-file', 'reviewer.md'],
    workspace: { 'reviewer.md': reviewer },
  },
  async ({ product, model }) => {
    model.script(say('Reviewed the change.'), say('Still reviewing.'));

    await product.send('Check this change.');
    await product.waitIdle();
    await product.expectReply('Reviewed the change.');

    await product.restart();
    await product.send('And now?');
    await product.waitIdle();
    await product.expectReply('Still reviewing.');

    const requests = model.requests('main');
    expect(requests, '重启前后各问一次').toHaveLength(2);
    for (const request of requests) {
      expect(request.view.system, '主模型收到文件里的指令').toContain('You only review code and never edit it.');
      expect(request.tools, '主模型只拿到文件允许的工具').toEqual(['Read', 'select_tools']);
    }
  },
);
