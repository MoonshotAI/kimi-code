import { held, say } from '@moonshot-ai/testkit/model';

import { BROWSER_PERMISSION, browse, browserElement, browserTab, expect, lastBrowserText, openBrowserPage, scenario, TIMEOUTS } from '../../support/scenario';

const original = 'batch,items\nNovember,42\n';
const saved = { 'receipt.csv': original, 'receipt (1).csv': 'batch,items\nDecember,17\n' };

scenario(
  'saves an agent download beside the existing receipt and refuses an oversized archive',
  {
    onlyOn: ['desktop'],
    reason: 'Only Desktop has the built-in browser and its agent download limit.',
    browserSite: true,
    config: BROWSER_PERMISSION,
    homeFiles: { 'Downloads/receipt.csv': original },
  },
  async ({ product, model, site, expectDownloads }) => {
    await product.setAgentDownloadLimit('100 MB');
    await expectDownloads({ 'receipt.csv': original });
    model.script(
      ...openBrowserPage(`${site.origin}/reports`),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'link', 'Download receipt')),
      held('download', browse('browser.get_downloads')),
      say('The monthly report is ready.'),
    );
    await product.send('Download the receipt from the reports page.');
    await model.hold('download').reached();
    await expectDownloads(saved);
    model.hold('download').release();
    await product.waitIdle();
    await product.expectReply('The monthly report is ready.');
    const first = model.requests('main').at(-1)!;
    const report = lastBrowserText(first);
    expect(report, '模型看到另存的文件名').toContain('receipt (1).csv');
    expect(report, '模型看到收据下载完成').toContain('receipt.csv,completed,');
    expect(first.texts('tool').slice(-2).join('\n'), '浏览器告知模型已自动保存收据').toMatch(/message: receipt\.csv\s+outcome: saved\s+answerer: auto/);

    model.script(
      browse('browser.activate_tab', browserTab),
      browse('page.elements.snapshot', browserTab),
      (request) => browse('page.element.click', browserElement(request, 'link', 'Download archive')),
      held('stream', browse('browser.get_downloads')),
      say('The archive exceeds the limit.'),
    );
    await product.send('Download the archive too.');
    await model.hold('stream').reached();
    await expect.poll(() => site.interruptedArchiveBytes ?? 0, { message: '传输超过 100 MB 后浏览器主动断开下载', timeout: TIMEOUTS.server }).toBeGreaterThan(100 * 1_024 ** 2);
    await expectDownloads(saved);
    model.hold('stream').release();
    await product.waitIdle();
    await product.expectReply('The archive exceeds the limit.');
    const last = model.requests('main').at(-1)!;
    const refused = last.texts('tool').slice(-2).join('\n');
    expect(refused, '浏览器告知模型因文件过大而自动拒绝本次下载').toContain('archive.bin,too-large,auto,');
    expect(refused, '模型得知下载过程中超出了用户设置的上限').toContain('exceeds the 100 MB agent download limit');
    expect(lastBrowserText(last), '下载历史中压缩包已取消').toContain('archive.bin,cancelled,');
    await expectDownloads(saved);
  },
);
