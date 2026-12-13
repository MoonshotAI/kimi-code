import { edit, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'leaves the file unchanged when the user rejects the edit',
  { workspace: { 'b.txt': 'old\n' } },
  async ({ product, model, workspace }) => {
    const prompt = 'Change old to new in b.txt.';
    model.script(edit({ path: 'b.txt', old_string: 'old', new_string: 'new' }), say('Okay, I left b.txt unchanged.'));

    await product.send(prompt);
    await product.reject();
    await product.waitIdle();

    const requests = model.requests('main');
    expect(requests.map((request) => request.firstUserText), '拒绝编辑后仍在原请求的对话中继续').toEqual([prompt, prompt]);
    expect(requests[1]?.texts('tool').join('\n'), '模型知道编辑因用户拒绝而未执行').toContain('was not run because the user rejected the approval request.');
    await product.expectTool({ name: 'Edit', target: 'b.txt', status: 'rejected' });
    await product.expectReply('Okay, I left b.txt unchanged.');
    await workspace.expectFile('b.txt', 'old\n');
  },
);
