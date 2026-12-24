import { bash, call, held, say, taskStop, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

function receipt(request: ModelRequest, callId: string): string {
  const results = request.view.messages.filter(message => message.role === 'tool' && message.callId === callId);
  expect(results, `工具调用 ${callId} 只收到自己的一个结果`).toHaveLength(1);
  return results[0]!.text;
}

function taskId(request: ModelRequest, callId: string): string {
  const id = /^task_id: (\S+)$/m.exec(receipt(request, callId))?.[1];
  if (!id) throw new Error(`No task ID in the result of ${callId}.`);
  return id;
}

scenario('rejects a request to stop one monitor, then approves it, receives the other monitor’s completion, and after a restart lists how both ended', {}, async ({ product, model, workspace }) => {
  const gate = `node -e "const fs = require('node:fs'); const watcher = fs.watch('.', check); function check() { if (fs.existsSync('release.txt')) watcher.close(); } check();"`;
  const north = 'Watch the north route';
  const south = 'Watch the south route';
  model.script(
    bash({ command: `${gate}; echo late > north.txt`, description: north, run_in_background: true }, { id: 'start_north' }),
    bash({ command: `${gate}; echo arrived > south.txt`, description: south, run_in_background: true }, { id: 'start_south' }),
    say('Both routes are monitored.'),
  );
  await product.send('Monitor both routes.');
  await product.approve();
  await product.approve();
  await product.waitIdle();
  await product.expectReply('Both routes are monitored.');

  const launched = model.requests('main').at(-1)!;
  const northId = taskId(launched, 'start_north');
  const southId = taskId(launched, 'start_south');
  expect(northId, '两条命令各有独立的任务标识').not.toBe(southId);
  model.script(
    taskStop(northId, { id: 'declined' }),
    say('Both monitors remain active.'),
    taskStop({ task_id: northId, reason: 'Route retired' }, { id: 'approved' }),
    held('stopped', say('Only the south route is monitored.')),
    held('completed', say('The south route is complete.')),
  );

  await product.send('Stop the north monitor.');
  await product.reject();
  await product.waitIdle();
  await product.expectReply('Both monitors remain active.');
  const declined = model.requests('main').at(-1)!;
  expect(receipt(declined, 'declined'), '拒绝后模型明确知道停止操作未执行').toContain('was not run because the user rejected');
  expect(declined.userTextsSinceReply.join('\n'), '拒绝不会触发停止通知').not.toContain(`task:${northId}:killed`);

  await product.send('Now stop the north monitor.');
  await product.approve();
  const stopped = await model.hold('stopped').reached();
  model.hold('stopped').release();
  await expect.poll(() => stopped.state, { message: '停止通知对应的回复已发完', timeout: 30_000 }).toBe('finished');
  expect(receipt(stopped, 'approved').split('\n'), '批准后实际停止北线任务').toContain(`task_id: ${northId}`);
  expect(stopped.userTextsSinceReply.join('\n'), '本回合收到北线的停止通知').toContain(`task:${northId}:killed`);
  await product.waitIdle();
  await product.expectReply('Only the south route is monitored.');

  await workspace.write('release.txt', '');
  const completed = await model.hold('completed').reached();
  model.hold('completed').release();
  await expect.poll(() => completed.state, { message: '南线完成通知已有模型回复', timeout: 30_000 }).toBe('finished');
  await product.waitIdle();
  await product.expectReply('The south route is complete.');
  expect(completed.userTextsSinceReply.join('\n'), '仍在运行的任务单独汇报完成').toContain(`${south} completed.`);
  expect(completed.userTextsSinceReply.join('\n'), '完成通知属于南线任务').toContain(`task:${southId}:completed`);
  expect(model.requests('main'), '三轮对话和完成通知没有多发请求').toHaveLength(8);
  await workspace.expectFile('south.txt', 'arrived\n');
  await workspace.expectMissing('north.txt');

  await product.restart();
  model.script(call('TaskList', { active_only: false }, { id: 'listed' }), say('North was stopped and south finished.'));
  await product.send('How did the two monitors end?');
  await product.waitIdle();
  await product.expectReply('North was stopped and south finished.');
  const rows = receipt(model.requests('main').at(-1)!, 'listed').split('\n---\n').map((row) => row.split('\n'));
  expect(rows, '重启后模型仍能列出两个已结束的任务').toHaveLength(2);
  expect(rows.find((row) => row.includes(`task_id: ${northId}`)), '停掉的任务还是停掉的，并带着当时的原因').toEqual(
    expect.arrayContaining(['status: killed', 'stop_reason: Route retired']),
  );
  expect(rows.find((row) => row.includes(`task_id: ${southId}`)), '跑完的任务还是跑完的').toContain('status: completed');
});
