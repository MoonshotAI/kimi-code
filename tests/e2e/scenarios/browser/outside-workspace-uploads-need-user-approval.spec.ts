import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserTab, expect, lastBrowserText, openBrowserPage, scenario, uploadBrowserFile } from '../../support/scenario';

scenario(
  'workspace files upload directly while outside files need a denial or one-time approval',
  {
    onlyOn: ['desktop'],
    reason: 'Only the Desktop built-in browser lets an agent answer a page file chooser.',
    browserSite: true,
    workspace: { 'workspace-receipt.txt': 'workspace receipt\n' },
    outsideFiles: { 'private-notes.txt': 'private notes\n', 'outside-receipt.txt': 'outside receipt\n' },
    config: BROWSER_PERMISSION,
  },
  async ({ product, model, site, workspace, outsideFile }) => {
    const denied = outsideFile('private-notes.txt');
    const allowed = outsideFile('outside-receipt.txt');
    model.script(
      ...openBrowserPage(`${site.origin}/upload`),
      ...uploadBrowserFile(model, { file: workspace.path('workspace-receipt.txt') }, say('Workspace receipt uploaded.')),
    );
    await product.send('Upload the workspace receipt.');
    await product.waitIdle();
    await product.expectReply('Workspace receipt uploaded.');
    const workspaceResult = lastBrowserText(model.requests('main').at(-1)!);
    expect(workspaceResult, '工作区内文件上传操作成功').toContain('ok: true');
    expect(workspaceResult, '模型得知工作区内文件已上传').toContain('uploaded');
    expect(workspaceResult, '工作区内文件上传不需要等待用户批准').not.toContain('WAITING_FOR_USER');
    await expect.poll(() => site.files, { message: '回环站点只收到指定的工作区内文件' }).toEqual(['workspace-receipt.txt']);
    await expect(product.answerUpload('allow', workspace.path('workspace-receipt.txt')), '工作区内文件直接上传后没有遗留审批').rejects.toThrow('no upload is waiting');

    model.script(
      ...uploadBrowserFile(
        model,
        { file: denied, requiresApproval: true },
        (request) => held('deny-upload', browse('tab.get_state', browserTab(request))),
        held('denial-reported', say('The private notes were denied.')),
      ),
    );
    await product.send('Try uploading the private notes.');
    const waitingDeny = await model.hold('deny-upload').reached();
    expect(lastBrowserText(waitingDeny), '尝试上传私有文件时，模型得知要等用户批准').toContain('WAITING_FOR_USER');
    expect(lastBrowserText(waitingDeny), '私有文件上传的等待提示包含目标站点').toContain(site.origin);
    expect(site.files, '私有文件未获批准前，回环站点收不到它').toEqual(['workspace-receipt.txt']);
    await product.answerUpload('deny', denied);
    model.hold('deny-upload').release();
    const deniedResult = await model.hold('denial-reported').reached();
    expect(lastBrowserText(deniedResult), '用户拒绝后，模型得知上传已被拒绝').toContain('denied');
    expect(lastBrowserText(deniedResult), '拒绝结果明确指出被拒的是私有笔记文件').toContain('private-notes.txt');
    await expect.poll(() => site.cancels, { message: '用户拒绝后，页面收到一次文件选择取消' }).toBe(1);
    expect(site.files, '用户拒绝后，回环站点仍没有收到私有文件').toEqual(['workspace-receipt.txt']);
    model.hold('denial-reported').release();
    await product.waitIdle();
    await product.expectReply('The private notes were denied.');

    model.script(
      ...uploadBrowserFile(
        model,
        { file: allowed, requiresApproval: true },
        (request) => held('allow-upload', browse('tab.get_state', browserTab(request))),
        say('The outside receipt was uploaded once.'),
      ),
    );
    await product.send('Upload the outside receipt with my approval.');
    const waitingAllow = await model.hold('allow-upload').reached();
    expect(lastBrowserText(waitingAllow), '尝试上传外部收据时，模型同样要等用户批准').toContain('WAITING_FOR_USER');
    expect(site.files, '外部收据尚未获批时，回环站点收不到它').toEqual(['workspace-receipt.txt']);
    await product.answerUpload('allow', allowed);
    model.hold('allow-upload').release();
    await product.waitIdle();
    const allowedResult = lastBrowserText(model.requests('main').at(-1)!);
    expect(allowedResult, '模型得知用户已批准这次外部收据上传').toContain('accepted');
    expect(allowedResult, '用户批准后，模型得知外部收据已上传').toContain('uploaded');
    expect(allowedResult, '上传结果明确指向获批的外部收据文件').toContain('outside-receipt.txt');
    await expect.poll(() => site.files, { message: '批准后回环站点只新增一次获批的外部收据' }).toEqual(['workspace-receipt.txt', 'outside-receipt.txt']);
    await workspace.expectFile('workspace-receipt.txt', 'workspace receipt\n');
    await product.expectReply('The outside receipt was uploaded once.');
  },
);
