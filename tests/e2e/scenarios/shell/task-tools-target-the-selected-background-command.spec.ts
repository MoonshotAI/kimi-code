import { bash, call, held, say, taskOutput, taskStop, type ModelRequest } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

function resultFor(request: ModelRequest, callId: string): string {
  const results = request.view.messages.filter((message) => message.role === 'tool' && message.callId === callId);
  expect(results, `工具调用 ${callId} 只收到自己的一个结果`).toHaveLength(1);
  return results[0]!.text;
}

function launched(request: ModelRequest, callId: string): string {
  const id = /^task_id: (\S+)$/m.exec(resultFor(request, callId))?.[1];
  if (!id) throw new Error(`No task ID in the result of ${callId}.`);
  return id;
}

const files = { 'north.ready': '', 'south.ready': '' };

scenario('reads a live log and stops only the approved task from a list of two commands', { workspace: files }, async ({ product, model, workspace }) => {
  const gate = `node -e "const fs = require('node:fs'); const watcher = fs.watch('.', check); function check() { if (fs.existsSync('release.txt')) watcher.close(); } check();"`;
  const north = 'Watch the north route';
  const south = 'Watch the south route';
  model.script(
    bash({ command: `printf 'north-%s\\n' open | tee north.ready; ${gate}; echo late > north.txt`, description: north, run_in_background: true }, { id: 'start_north' }),
    bash({ command: `printf 'south-%s\\n' open | tee south.ready; ${gate}; echo arrived > south.txt`, description: south, run_in_background: true }, { id: 'start_south' }),
    say('Both routes are monitored.'),
  );

  await product.send('Monitor both routes.');
  await product.approve();
  await product.approve();
  await product.waitIdle();
  await product.expectReply('Both routes are monitored.');
  await expect.poll(() => workspace.read('north.ready'), { message: '北线进程已输出第一行', timeout: 30_000 }).toBe('north-open\n');
  await expect.poll(() => workspace.read('south.ready'), { message: '南线进程已输出第一行', timeout: 30_000 }).toBe('south-open\n');
  await workspace.expectFile('north.ready', 'north-open\n');
  await workspace.expectFile('south.ready', 'south-open\n');

  const launches = model.requests('main');
  expect(launches, '启动两条命令后，模型已拿到两份启动回执').toHaveLength(3);
  const northId = launched(launches[2]!, 'start_north');
  const southId = launched(launches[2]!, 'start_south');
  expect(northId, '两条命令各有独立的任务标识').not.toBe(southId);
  model.script(
    call('TaskList', {}, { id: 'list_before' }),
    taskOutput(northId, { id: 'north_log' }),
    taskStop(northId, { id: 'declined' }),
    say('Both monitors remain active.'),
    taskStop({ task_id: northId, reason: 'Route retired' }, { id: 'stop_north' }),
    taskOutput(northId, { id: 'stopped_log' }),
    call('TaskList', {}, { id: 'list_after' }),
    say('Only the south route is monitored.'),
    held('south finished', say('The south route is complete.')),
  );

  await product.send('List the monitors, read the north log and stop that monitor.');
  await product.reject();
  await product.waitIdle();
  await product.expectReply('Both monitors remain active.');
  const declined = resultFor(model.requests('main')[6]!, 'declined');
  expect(declined, '拒绝后模型明确知道停止操作未执行').toContain('was not run because the user rejected');

  await product.send('Now stop the north monitor. Check its final log and list the remaining monitors.');
  await product.approve();
  await expect.poll(() => model.requests('main')[10]?.state, { message: '停止通知后的任务复查已完成', timeout: 30_000 }).toBe('finished');
  await product.waitIdle();
  await product.expectReply('Only the south route is monitored.');
  const requests = model.requests('main');
  expect(requests, '停止后完成快照读取和复查，未额外发出请求').toHaveLength(11);
  const before = resultFor(requests[4]!, 'list_before');
  expect(before.split('\n'), '模型收到两项活动任务的总数').toContain('active_background_tasks: 2');
  const rows = before.split('\n---\n');
  expect(rows, '首次查询只列出两条活动命令').toHaveLength(2);
  for (const [id, description] of [[northId, north], [southId, south]] as const) {
    const row = rows.map((text) => text.split('\n')).find((lines) => lines.includes(`task_id: ${id}`));
    expect(row, '每个任务的标识、名称和运行状态出现在同一条记录中').toContain(`description: ${description}`);
    expect(row, '命令仍在运行').toContain('status: running');
  }
  const log = resultFor(requests[5]!, 'north_log');
  expect(log.split('\n'), '读取的是第一条命令的实时快照').toContain(`task_id: ${northId}`);
  expect(log, '没有等命令结束才返回日志').toContain('retrieval_status: not_ready');
  expect(log, '后台命令在读取快照时仍在运行').toContain('status: running');
  expect(log, '第一条命令没有串入第二条的输出').not.toContain('south-open');
  const stopped = resultFor(requests[8]!, 'stop_north');
  expect(stopped.split('\n'), '停止回执对应用户选择的北线任务').toContain(`task_id: ${northId}`);
  expect(stopped, '审批后第一条命令已终止').toContain('status: killed');
  expect(stopped.split('\n'), '回执保留获批的停止原因').toContain('reason: Route retired');
  expect(requests[8]?.userTextsSinceReply.join('\n'), '收到北线任务的停止通知').toContain(`task:${northId}:killed`);
  const final = resultFor(requests[9]!, 'stopped_log');
  expect(final.split('\n'), '停止后读回同一个任务的记录').toContain(`task_id: ${northId}`);
  expect(final.split('\n'), '停止后已可取回最终结果').toContain('retrieval_status: success');
  expect(final, '最终快照显示任务已被停止').toContain('status: killed');
  expect(final.split('[output]\n')[1]?.trim(), '最终输出区只有北线实际写出的正文').toBe('north-open');
  const after = resultFor(requests[10]!, 'list_after').split('\n');
  expect(after, '停止后活动列表中只剩一项').toContain('active_background_tasks: 1');
  expect(after, '第二条命令仍在活动列表中').toContain(`task_id: ${southId}`);
  expect(after, '保留的任务仍在运行').toContain('status: running');
  expect(after, '停止的命令从活动列表消失').not.toContain(`task_id: ${northId}`);

  await workspace.write('release.txt', '');
  const completed = await model.hold('south finished').reached();
  model.hold('south finished').release();
  await expect.poll(() => completed.state, { message: '第二条命令的完成通知已有模型回复', timeout: 30_000 }).toBe('finished');
  await product.waitIdle();
  await product.expectReply('The south route is complete.');
  expect(completed.userTextsSinceReply.join('\n'), '仍在运行的任务单独汇报完成').toContain(`${south} completed.`);
  expect(completed.userTextsSinceReply.join('\n'), '完成通知属于南线任务').toContain(`task:${southId}:completed`);
  expect(model.requests('main'), '两条任务各产生一次终态通知且没有额外回合').toHaveLength(12);
  await workspace.expectFile('south.txt', 'arrived\n');
  await workspace.expectMissing('north.txt');
});
