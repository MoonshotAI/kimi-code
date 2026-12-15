import { held, say } from '@moonshot-ai/testkit/model';

import { expect, occupyImportedSession, scenario } from '../../support/scenario';

scenario(
  'imports a CLI session, opens it while the CLI is busy again, and sends the waiting Desktop message exactly once after the terminal exits',
  { onlyOn: ['desktop'], reason: 'Desktop hides sessions from the CLI until the user explicitly imports them.' },
  async (context) => {
    const { product, model } = context;
    const first = 'Check the shipment.';
    const busy = 'Confirm the route.';
    const draft = 'When should we depart?';
    model.script(say('Ready for dispatch.'), say('Notes saved.'), held('route', say('Take the coastal road.')), say('Leave at noon.'));
    const terminal = await occupyImportedSession(context, first, busy);
    await product.sendWhileInUse(draft, 'Kimi Code CLI');
    expect(model.requests('main'), '会话被占用时桌面请求不能发出').toHaveLength(3);
    model.hold('route').release();
    await terminal.waitIdle();
    await terminal.expectReply('Take the coastal road.');
    await terminal.exit();
    await product.retrySend();
    await product.waitIdle();
    await product.expectTranscript('Take the coastal road.');
    await product.expectTranscript(draft);
    await product.expectReply('Leave at noon.');
    const requests = model.requests('main');
    expect(requests.map(request => request.userTextsSinceReply), '导入并重试保留两轮终端输入和原始草稿，各发送一次').toEqual([[first], ['File a separate note.'], [busy], [draft]]);
    expect(requests[3]?.texts('assistant'), '重试携带终端释放会话前最后完成的回答').toEqual(['Ready for dispatch.', 'Take the coastal road.']);
  },
);
