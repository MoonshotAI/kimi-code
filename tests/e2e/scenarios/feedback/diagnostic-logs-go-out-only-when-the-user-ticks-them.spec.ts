import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const ZIP_ENTRY = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

scenario(
  'sends feedback without diagnostic logs unless the user ticks them, and uploads the archive Desktop collects once when ticked',
  {
    kimiAccount: true,
    onlyOn: ['desktop'],
    reason: 'Only Desktop offers Submit diagnostic logs: it collects them from its own log files. The web UI has no way to reach them, and the terminal UI and ACP have no such option.',
  },
  async ({ product, model, kimi }) => {
    model.script(say('The build is green.'));
    await product.send('Check the build.');
    await product.waitIdle();
    await product.expectReply('The build is green.');
    await product.signIn();

    await product.sendFeedback('The app froze once.');
    await product.sendFeedback('The app froze again.', { diagnostics: true });
    await expect.poll(() => kimi.feedback()[1]?.uploads[0]?.completion, { timeout: 30_000 }).toBeDefined();

    const [plain, withLogs, ...more] = kimi.feedback();
    expect(more).toEqual([]);
    expect(plain?.body).toMatchObject({ content: 'The app froze once.', info: { client: 'desktop', upload_logs: false } });
    expect(plain?.uploads).toEqual([]);
    expect(withLogs?.body).toMatchObject({ content: 'The app froze again.', info: { client: 'desktop', upload_logs: true } });
    expect(withLogs?.uploads).toHaveLength(1);
    expect(withLogs?.uploads[0]?.request['file_name']).toMatch(/\.zip$/);
    expect(Buffer.from(withLogs?.uploads[0]?.bytes ?? []).subarray(0, ZIP_ENTRY.length).equals(ZIP_ENTRY)).toBe(true);
  },
);
