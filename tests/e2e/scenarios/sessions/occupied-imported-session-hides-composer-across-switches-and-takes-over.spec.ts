import { expect, occupyImportedSession, scenario } from '../../support/scenario';

scenario(
  'keeps an imported session read-only across session switches while the CLI uses it, then takes it over from the banner and sends once',
  { onlyOn: ['desktop'], reason: 'The imported session and the separate Desktop session each have their own draft and access state.' },
  async (context) => {
    const { product, model } = context;
    const draft = 'Reserve the crane.';
    const cli = await occupyImportedSession(context, 'Prepare a delivery.', 'Choose a route.', 'Route agreed.', 'Crane reserved.');
    await product.expectSessionInUse('Kimi Code CLI');
    expect(model.requests('main'), '会话被占用期间桌面不能发出请求').toHaveLength(3);

    await product.openSession('File a separate note.');
    await product.expectComposer('');
    await product.openSession('Prepare a delivery.');
    await product.expectSessionInUse('Kimi Code CLI');

    await product.takeOverHere();
    await product.expectComposer('');
    await product.send(draft);
    await product.waitIdle();
    await product.expectReply('Crane reserved.');
    await cli.waitIdle();

    const requests = model.requests('main');
    expect(requests, '来回切换没有发请求，横幅接管后只发出一次新消息').toHaveLength(4);
    expect(requests[2]?.state, '对方未完成的回合被横幅接管打断').toBe('aborted');
    expect(requests[3]?.userTextsSinceReply, '模型收到对方未答完的提问和这次的新消息').toEqual(['Choose a route.', draft]);
    expect(requests[3]?.texts('assistant'), '重开导入会话时保留终端已写下的回答且没有其他会话内容').toEqual(['Ready for dispatch.']);
  },
);
