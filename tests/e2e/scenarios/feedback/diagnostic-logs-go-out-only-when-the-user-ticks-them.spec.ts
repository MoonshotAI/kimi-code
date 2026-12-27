import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const ZIP_ENTRY = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

scenario(
  'sends feedback without diagnostic logs unless the user ticks them, and uploads the archive Desktop collects once when ticked',
  {
    kimiAccount: true,
    onlyOn: ['desktop'],
    reason: 'Only Desktop offers Submit diagnostics (logs and crash reports): it collects them from its own diagnostic files. The web UI has no way to reach them, and the terminal UI and ACP have no such option.',
  },
  async ({ product, model, kimi }) => {
    model.script(say('The build is green.'));
    await product.send('Check the build.');
    await product.waitIdle();
    await product.expectReply('The build is green.');
    await product.signIn();

    await product.sendFeedback('The app froze once.');
    await product.sendFeedback('The app froze again.', { diagnostics: true });
    await expect.poll(() => kimi.feedback()[1]?.uploads[0]?.completion, { message: '勾选诊断日志后，日志归档已完成上传', timeout: 30_000 }).toBeDefined();

    const [plain, withLogs, ...more] = kimi.feedback();
    expect(more, '两次提交只产生两条反馈，没有重复提交').toEqual([]);
    expect(plain?.body, '未勾选时，桌面反馈文字原样送达且标明不带日志').toMatchObject({ content: 'The app froze once.', info: { client: 'desktop', upload_logs: false } });
    expect(plain?.uploads, '未勾选诊断日志时，没有上传任何附件').toEqual([]);
    expect(withLogs?.body, '勾选后，桌面反馈文字原样送达且标明带日志').toMatchObject({ content: 'The app froze again.', info: { client: 'desktop', upload_logs: true } });
    expect(withLogs?.uploads, '勾选诊断日志后只上传一个归档').toHaveLength(1);
    expect(withLogs?.uploads[0]?.request['file_name'], '现状：诊断日志归档以 .zip 文件名上传').toMatch(/\.zip$/);
    expect(Buffer.from(withLogs?.uploads[0]?.bytes ?? []).subarray(0, ZIP_ENTRY.length).equals(ZIP_ENTRY), '现状：上传的诊断日志带有 ZIP 文件头').toBe(true);
  },
);
