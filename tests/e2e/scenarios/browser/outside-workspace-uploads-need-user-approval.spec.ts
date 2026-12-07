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
      ...uploadBrowserFile(model, workspace.path('workspace-receipt.txt'), say('Workspace receipt uploaded.')),
    );
    await product.send('Upload the workspace receipt.');
    await product.waitIdle();
    await product.expectReply('Workspace receipt uploaded.');
    const workspaceResult = lastBrowserText(model.requests('main').at(-1)!);
    expect(workspaceResult).toContain('ok: true');
    expect(workspaceResult).toContain('uploaded');
    expect(workspaceResult).not.toContain('WAITING_FOR_USER');
    await expect.poll(() => site.files).toEqual(['workspace-receipt.txt']);
    await expect(product.answerUpload('allow', workspace.path('workspace-receipt.txt'))).rejects.toThrow('no upload is waiting');

    model.script(
      ...uploadBrowserFile(
        model,
        denied,
        (request) => held('deny-upload', browse('tab.get_state', browserTab(request))),
        held('denial-reported', say('The private notes were denied.')),
      ),
    );
    await product.send('Try uploading the private notes.');
    const waitingDeny = await model.hold('deny-upload').reached();
    expect(lastBrowserText(waitingDeny)).toContain('WAITING_FOR_USER');
    expect(lastBrowserText(waitingDeny)).toContain(site.origin);
    expect(site.files).toEqual(['workspace-receipt.txt']);
    await product.answerUpload('deny', denied);
    model.hold('deny-upload').release();
    const deniedResult = await model.hold('denial-reported').reached();
    expect(lastBrowserText(deniedResult)).toContain('denied');
    expect(lastBrowserText(deniedResult)).toContain('private-notes.txt');
    await expect.poll(() => site.cancels).toBe(1);
    expect(site.files).toEqual(['workspace-receipt.txt']);
    model.hold('denial-reported').release();
    await product.waitIdle();
    await product.expectReply('The private notes were denied.');

    model.script(
      ...uploadBrowserFile(
        model,
        allowed,
        (request) => held('allow-upload', browse('tab.get_state', browserTab(request))),
        say('The outside receipt was uploaded once.'),
      ),
    );
    await product.send('Upload the outside receipt with my approval.');
    const waitingAllow = await model.hold('allow-upload').reached();
    expect(lastBrowserText(waitingAllow)).toContain('WAITING_FOR_USER');
    expect(site.files).toEqual(['workspace-receipt.txt']);
    await product.answerUpload('allow', allowed);
    model.hold('allow-upload').release();
    await product.waitIdle();
    const allowedResult = lastBrowserText(model.requests('main').at(-1)!);
    expect(allowedResult).toContain('accepted');
    expect(allowedResult).toContain('uploaded');
    expect(allowedResult).toContain('outside-receipt.txt');
    await expect.poll(() => site.files).toEqual(['workspace-receipt.txt', 'outside-receipt.txt']);
    await workspace.expectFile('workspace-receipt.txt', 'workspace receipt\n');
    await product.expectReply('The outside receipt was uploaded once.');
  },
);
