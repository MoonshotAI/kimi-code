import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserTab, expect, lastBrowserText, openBrowserPage, scenario, uploadBrowserFile } from '../../support/scenario';

scenario(
  'attaches the approved file among namesakes and asks again for the same file on the same page',
  {
    onlyOn: ['desktop'],
    reason: 'Only the Desktop browser lets the agent select files and the user approve an upload.',
    browserSite: true,
    config: BROWSER_PERMISSION,
    workspace: { 'receipt.txt': 'batch-01' },
    outsideFiles: { 'receipt.txt': 'batch-02' },
  },
  async ({ product, model, site, outsideFile }) => {
    const receipt = outsideFile('receipt.txt');
    model.script(
      ...openBrowserPage(`${site.origin}/upload?digest`),
      ...uploadBrowserFile(
        model,
        { file: receipt, requiresApproval: true },
        (request) => held('first-choice', browse('page.text.snapshot', browserTab(request))),
        say('The page received your file.'),
      ),
    );
    await product.send('Select the external receipt and check what the page received.');
    const first = await model.hold('first-choice').reached();
    expect(lastBrowserText(first), '第一次选择外部文件需要等待用户批准').toContain('WAITING_FOR_USER');
    expect(site.files, '批准前页面没有收到任何文件').toEqual([]);
    await product.answerUpload('allow', receipt);
    await expect.poll(() => site.files, { message: '页面只收到一次文件选择' }).toEqual(['receipt.txt']);
    model.hold('first-choice').release();
    await product.waitIdle();
    await product.expectReply('The page received your file.');
    const snapshot = lastBrowserText(model.requests('main').at(-1)!);
    expect(snapshot, '页面读取到的是获批的 batch-02，核对实际文件内容的 SHA-256').toContain('2d7a4d71ba6fd297c9a412e4693c723effad3d7b0f70a54bc300670eb04dde33');

    model.script(
      ...uploadBrowserFile(
        model,
        { file: receipt, requiresApproval: true },
        (request) => held('next-choice', browse('tab.get_state', browserTab(request))),
        say('The second upload was denied.'),
      ),
    );
    await product.send('Select the same external receipt again.');
    const second = await model.hold('next-choice').reached();
    expect(lastBrowserText(second), '同站点同文件再次选择，不能沿用上一次授权').toContain('WAITING_FOR_USER');
    expect(site.files, '第二次等待批准时页面没有收到新文件').toEqual(['receipt.txt']);
    await product.answerUpload('deny', receipt);
    model.hold('next-choice').release();
    await product.waitIdle();
    await product.expectReply('The second upload was denied.');
    expect(lastBrowserText(model.requests('main').at(-1)!), '模型收到第二次上传被拒绝的结果').toContain('denied');
    await expect.poll(() => site.cancels, { message: '第二次选择被取消一次' }).toBe(1);
    expect(site.files, '拒绝后站点仍只有首次获批的文件').toEqual(['receipt.txt']);
  },
);
