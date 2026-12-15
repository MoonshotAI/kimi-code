import { held, say } from '@moonshot-ai/testkit/model';

import { expect, occupyImportedSession, scenario } from '../../support/scenario';

scenario(
  'restores a cancelled Desktop draft to the imported session and sends it after the CLI leaves',
  { onlyOn: ['desktop'], reason: 'The imported session and the separate Desktop session each have their own draft.' },
  async context => {
    const { product, model } = context;
    const draft = 'Reserve the crane.';
    model.script(say('Ready for dispatch.'), say('Notes saved.'), held('route', say('Route agreed.')), say('Crane reserved.'));
    const cli = await occupyImportedSession(context, 'Prepare a delivery.', 'Choose a route.');
    await product.sendWhileInUse(draft, 'Kimi Code CLI');
    await product.cancelBusySend();
    await product.expectComposer(draft);
    expect(model.requests('main'), '取消后模型没有收到草稿').toHaveLength(3);
    model.hold('route').release();
    await cli.waitIdle();
    await cli.exit();
    await product.openSession('File a separate note.');
    await product.expectComposer('');
    await product.openSession('Prepare a delivery.');
    await product.expectComposer(draft);
    await product.submit(draft);
    await product.waitIdle();
    await product.expectReply('Crane reserved.');
    const requests = model.requests('main');
    expect(requests, '重新提交只触发一次请求').toHaveLength(4);
    expect(requests[3]?.userTextsSinceReply, '模型收到完整恢复的草稿').toEqual([draft]);
    expect(requests[3]?.texts('assistant'), '重开导入会话时保留终端新回答且没有其他会话内容').toEqual(['Ready for dispatch.', 'Route agreed.']);
  },
);
