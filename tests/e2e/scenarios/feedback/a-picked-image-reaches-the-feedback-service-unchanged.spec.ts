import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const CHART = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');

scenario(
  'uploads the image the user picks in the feedback dialog to the feedback service, byte for byte, as part of that feedback',
  {
    kimiAccount: true,
    onlyOn: ['desktop', 'web'],
    reason: 'Feedback goes out from the /feedback dialog of Desktop and Web, where the user adds pictures and videos. The terminal UI and ACP cannot attach media to feedback.',
    workspace: { 'shots/chart.png': CHART },
  },
  async ({ product, model, kimi }) => {
    model.script(say('The chart is rendered.'));
    await product.send('Render the chart.');
    await product.waitIdle();
    await product.expectReply('The chart is rendered.');
    await product.signIn();

    await product.sendFeedback('The chart renders blank.', { media: ['shots/chart.png'] });
    await expect.poll(() => kimi.feedback()[0]?.uploads[0]?.completion, { timeout: 30_000 }).toBeDefined();

    const [feedback, ...more] = kimi.feedback();
    expect(more).toEqual([]);
    expect(feedback?.body).toMatchObject({ content: 'The chart renders blank.', info: { upload_session: false, upload_logs: false } });
    expect(feedback?.uploads).toHaveLength(1);
    expect(feedback?.uploads[0]?.request).toMatchObject({ file_name: 'chart.png', file_size: CHART.length });
    expect(Buffer.from(feedback?.uploads[0]?.bytes ?? []).equals(CHART)).toBe(true);
  },
);
