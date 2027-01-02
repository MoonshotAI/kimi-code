import { edit, read, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'restores an unsent draft when the external service returns and edits only the file read after reconnecting',
  {
    onlyOn: ['desktop', 'web'],
    reason: 'The window can stay open while the user restarts a separate kimi web service.',
    outsideGit: 'The pending edit is where the scenario checks what the reconnected window sent.',
    serverToken: 'typed',
    workspace: { 'north/order.txt': 'Unrelated order.\n', 'south/order.txt': 'Reserved: 17\n' },
  },
  async ({ product, model, workspace }) => {
    const path = 'south/order.txt';
    const first = 'Read the southern order.';
    const draft = 'Read it again and release the current reservation.';
    const followUp = 'Which reservation did you release?';
    const changed = 'Reserved: 42\n';
    const final = 'Released: 42\n';
    model.script(
      read(path), say('Order received.'),
      read(path), edit({ path, old_string: 'Reserved: 42', new_string: 'Released: 42' }), say('Reservation released.'),
      say('The updated reservation.'),
    );

    await product.send(first);
    await product.waitIdle();
    await product.expectReply('Order received.');
    expect(model.requests('main')[1]?.texts('tool').at(-1), '断线前模型读取原订单').toContain('Reserved: 17');

    await product.stopServer();
    await product.sendWithoutServer(draft);
    await product.expectComposer(draft);
    await workspace.write(path, changed);
    expect(model.requests('main'), '离线发送尚未触发新请求').toHaveLength(2);

    await product.startServer();
    await product.expectComposer(draft);
    await product.expectReply('Order received.');
    expect(model.requests('main'), '服务恢复未自行提交草稿').toHaveLength(2);
    await product.submit(draft);
    await product.expectApproval({ name: 'Edit', target: path });
    const beforeApproval = model.requests('main');
    expect(beforeApproval, '只提交一次并在编辑前拿到一次新的读取结果').toHaveLength(4);
    expect(beforeApproval[2]?.userTextsSinceReply, '提交从原输入框恢复的草稿').toEqual([draft]);
    expect(beforeApproval[2]?.texts('assistant'), '重连后沿用原会话').toEqual(['', 'Order received.']);
    expect(beforeApproval[3]?.texts('tool').at(-1), '第二次读取包含离线期间的新内容').toContain('Reserved: 42');
    await workspace.expectFile(path, changed);
    await product.approve();
    await product.waitIdle();
    await product.expectReply('Reservation released.');
    const results = model.requests('main')[4]?.view.messages.filter(m => m.role === 'tool');
    expect(results?.map(result => result.callId), '模型收到与两次读取和本次编辑一一对应的三个工具结果').toEqual([model.callId(0, 0), model.callId(2, 0), model.callId(3, 0)]);
    await workspace.expectFile(path, final);
    await workspace.expectFile('north/order.txt', 'Unrelated order.\n');

    await product.restart();
    await product.expectTranscript(draft);
    await product.send(followUp);
    await product.waitIdle();
    await product.expectReply('The updated reservation.');
    const requests = model.requests('main');
    expect(requests, '重开不重放离线操作或工具').toHaveLength(6);
    expect(requests[5]?.texts('user').filter(text => !text.startsWith('<system-reminder>')), '原问题、离线草稿和追问各一份且有序').toEqual([first, draft, followUp]);
    expect(requests[5]?.view.messages.filter(m => m.role === 'tool'), '重开后保留两次读取和一次编辑的原始调用标识与结果').toEqual(results);
    await workspace.expectFile(path, final);
    await workspace.expectFile('north/order.txt', 'Unrelated order.\n');
  },
);
