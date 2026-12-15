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
    await expect.poll(() => kimi.feedback()[0]?.uploads[0]?.completion, { message: '用户选中的反馈图片已完成上传', timeout: 30_000 }).toBeDefined();

    const [feedback, ...more] = kimi.feedback();
    expect(more, '添加图片只提交一条反馈，没有重复提交').toEqual([]);
    expect(feedback?.body, '图片反馈文字原样送达，且标明不附会话和诊断日志').toMatchObject({ content: 'The chart renders blank.', info: { upload_session: false, upload_logs: false } });
    expect(feedback?.uploads, '图片是这条反馈唯一的上传附件').toHaveLength(1);
    expect(feedback?.uploads[0]?.request, '反馈图片的文件名和大小与用户所选一致').toMatchObject({ file_name: 'chart.png', file_size: CHART.length });
    expect(Buffer.from(feedback?.uploads[0]?.bytes ?? []).equals(CHART), '反馈服务收到的图片字节与原图完全一致').toBe(true);
  },
);
