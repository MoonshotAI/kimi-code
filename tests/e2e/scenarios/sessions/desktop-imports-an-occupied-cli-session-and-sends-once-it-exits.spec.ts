import { expect, occupyImportedSession, scenario } from '../../support/scenario';

scenario(
  'imports a CLI session, turns read-only while the CLI is busy again, and sends the Desktop message exactly once after the terminal exits',
  { onlyOn: ['desktop'], reason: 'Desktop hides sessions from the CLI until the user explicitly imports them.' },
  async (context) => {
    const { product, model } = context;
    const first = 'Check the shipment.';
    const busy = 'Confirm the route.';
    const draft = 'When should we depart?';
    const terminal = await occupyImportedSession(context, first, busy, 'Take the coastal road.', 'Leave at noon.');
    await product.expectSessionInUse('Kimi Code CLI');
    expect(model.requests('main'), '会话被占用时桌面隐藏输入框，请求不能发出').toHaveLength(3);

    model.hold('route').release();
    await terminal.waitIdle();
    await terminal.expectReply('Take the coastal road.');
    await terminal.exit();

    await product.send(draft);
    await product.waitIdle();
    await product.expectTranscript('Take the coastal road.');
    await product.expectTranscript(draft);
    await product.expectReply('Leave at noon.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.userTextsSinceReply), '终端退出释放锁后桌面恢复输入框，新消息只发一次').toEqual([[first], ['File a separate note.'], [busy], [draft]]);
    expect(requests[3]?.texts('assistant'), '释放后发出的请求携带终端最后完成的回答').toEqual(['Ready for dispatch.', 'Take the coastal road.']);
  },
);
