import { edit, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'leaves the file unchanged when the user rejects the edit, and still shows it as rejected after a restart',
  {
    outsideGit: 'An edit can be rejected only when it asks.',
    workspace: { 'b.txt': 'old\n' },
  },
  async ({ product, model, workspace }) => {
    const prompt = 'Change old to new in b.txt.';
    model.script(edit({ path: 'b.txt', old_string: 'old', new_string: 'new' }), say('Okay, I left b.txt unchanged.'), say('You rejected the edit.'));

    await product.send(prompt);
    await product.reject();
    await product.waitIdle();

    const requests = model.requests('main');
    expect(requests.map((request) => request.firstUserText), '拒绝编辑后仍在原请求的对话中继续').toEqual([prompt, prompt]);
    expect(requests[1]?.texts('tool').join('\n'), '模型知道编辑因用户拒绝而未执行').toContain('was not run because the user rejected the approval request.');
    await product.expectTool({ name: 'Edit', target: 'b.txt', status: 'rejected' });
    await product.expectReply('Okay, I left b.txt unchanged.');
    await workspace.expectFile('b.txt', 'old\n');

    await product.restart();
    await product.expectTool({ name: 'Edit', target: 'b.txt', status: 'rejected' });
    await product.expectReply('Okay, I left b.txt unchanged.');
    await workspace.expectFile('b.txt', 'old\n');
    expect(model.requests('main'), '重启只还原历史，不再请求模型').toHaveLength(2);

    await product.send('Why is b.txt still old?');
    await product.waitIdle();
    await product.expectReply('You rejected the edit.');
    expect(model.requests('main')[2]?.texts('tool').join('\n'), '重启后追问，模型仍知道编辑被用户拒绝').toContain('was not run because the user rejected the approval request.');
  },
);
