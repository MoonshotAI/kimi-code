import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserTab, expect, lastBrowserText, openBrowserPage, selfTest, uploadBrowserFile } from '../support/scenario';

selfTest('answerUpload', {
  positive: Object.fromEntries((['allow', 'deny'] as const).map((choice) => [
    `answers ${choice} for the named file and waits for the dialog to disappear`,
    {
      browserSite: true as const,
      outsideFiles: { 'receipt.txt': 'receipt\n' },
      config: BROWSER_PERMISSION,
      run: async ({ product, model, site, outsideFile }) => {
        const file = outsideFile('receipt.txt');
        model.script(
          ...openBrowserPage(`${site.origin}/upload`),
          ...uploadBrowserFile(
            model,
            { file, requiresApproval: true },
            (request) => held('upload-waiting', browse('tab.get_state', browserTab(request))),
            say('Upload answered.'),
          ),
        );
        await product.send('Upload the receipt.');
        const waiting = await model.hold('upload-waiting').reached();
        expect(lastBrowserText(waiting)).toContain('WAITING_FOR_USER');
        await product.answerUpload(choice, file);
        model.hold('upload-waiting').release();
        await product.waitIdle();
        await expect(product.answerUpload(choice, file)).rejects.toThrow('no upload is waiting');
        if (choice === 'allow') await expect.poll(() => site.files).toEqual(['receipt.txt']);
        else {
          await expect.poll(() => site.cancels).toBe(1);
          expect(site.files).toEqual([]);
        }
        await product.expectReply('Upload answered.');
      },
    },
  ])),
  negative: {
    'fails when no upload is waiting': {
      outsideFiles: { 'receipt.txt': 'receipt\n' },
      run: async ({ product, model, outsideFile }) => {
        await expect(product.answerUpload('allow', outsideFile('receipt.txt'))).rejects.toThrow('no upload is waiting');
        model.script(say('Ready.'));
        await product.send('Say you are ready.');
        await product.waitIdle();
        await product.expectReply('Ready.');
      },
    },
    'fails for a different file without pressing either answer': {
      browserSite: true,
      outsideFiles: { 'receipt.txt': 'receipt\n', 'other/receipt.txt': 'other\n' },
      config: BROWSER_PERMISSION,
      run: async ({ product, model, site, outsideFile }) => {
        const file = outsideFile('receipt.txt');
        model.script(
          ...openBrowserPage(`${site.origin}/upload`),
          ...uploadBrowserFile(
            model,
            { file, requiresApproval: true },
            (request) => held('upload-waiting', browse('tab.get_state', browserTab(request))),
            say('Upload denied.'),
          ),
        );
        await product.send('Upload the receipt.');
        await model.hold('upload-waiting').reached();
        await expect(product.answerUpload('allow', outsideFile('other/receipt.txt'))).rejects.toThrow('nothing was pressed');
        await expect(product.answerUpload('deny', outsideFile('other/receipt.txt'))).rejects.toThrow('nothing was pressed');
        expect(site.files).toEqual([]);
        expect(site.cancels).toBe(0);
        await product.answerUpload('deny', file);
        model.hold('upload-waiting').release();
        await product.waitIdle();
        await expect.poll(() => site.cancels).toBe(1);
        expect(site.files).toEqual([]);
        await product.expectReply('Upload denied.');
      },
    },
  },
});
