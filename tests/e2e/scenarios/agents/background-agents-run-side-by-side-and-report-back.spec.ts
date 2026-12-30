import { agent, bash, batch, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'runs two background sub agents side by side, asks for one approval while the other works, and reports each result back to the parent',
  {
    except: {
      acp: 'An ACP editor sees no start of a turn the agent opens on its own, only the usage_update at its end, so the shared steps cannot wait for the replies of the two report turns; turn/background-task-reply-reaches-acp-editor covers that delivery with waitForUsageUpdates.',
    },
  },
  async ({ product, model, workspace }) => {
    const audit = { prompt: 'Audit the workspace files and record the result', description: 'Audit files' };
    const lint = { prompt: 'Lint the workspace sources and report findings', description: 'Lint sources' };
    const lintReport = 'Lint report: no findings.';
    const auditReport = 'Audit report: wrote audit.txt.';
    const command = 'echo audited > audit.txt';
    model.script(
      batch(agent({ ...audit, run_in_background: true }, { id: 'audit' }), agent({ ...lint, run_in_background: true }, { id: 'lint' })),
      say('Started two helpers.'),
      held('lint reported', say('The lint helper reported no findings.')),
      held('audit reported', say('Both helpers are done: the audit wrote audit.txt and lint is clean.')),
    );
    const auditLane = model.scriptFor(audit.prompt, held('audit asking', bash({ command, description: 'Write the audit file' })), say(auditReport));
    model.scriptFor(lint.prompt, held('lint working', say(lintReport)));

    await product.send('Audit the workspace and lint it with two helpers.');
    await product.expectReply('Started two helpers.');
    await model.hold('lint working').reached();
    await model.hold('audit asking').reached();
    model.hold('audit asking').release();
    await product.expectApproval({ name: 'Bash', target: command, from: audit.description });
    await workspace.expectMissing('audit.txt');

    model.hold('lint working').release();
    const lintReported = await model.hold('lint reported').reached();
    model.hold('lint reported').release();
    await product.expectReply('The lint helper reported no findings.');
    await product.expectApproval({ name: 'Bash', target: command, from: audit.description });

    await product.approve();
    const auditReported = await model.hold('audit reported').reached();
    model.hold('audit reported').release();
    await product.expectReply('Both helpers are done: the audit wrote audit.txt and lint is clean.');
    await workspace.expectFile('audit.txt', 'audited\n');

    const lintNotice = lintReported.userTextsSinceReply.join('\n');
    expect(lintNotice, '代码检查子 agent 完成时父 agent 收到完成通知').toContain('type="task.completed"');
    expect(lintNotice, '代码检查完成通知写明已完成的任务').toContain(`${lint.description} completed.`);
    expect(lintNotice, '代码检查完成通知不混入审计完成消息').not.toContain(`${audit.description} completed.`);
    const auditNotice = auditReported.userTextsSinceReply.join('\n');
    expect(auditNotice, '审计任务完成时父 agent 收到任务完成通知').toContain('type="task.completed"');
    expect(auditNotice, '审计任务的通知说明审计已完成').toContain(`${audit.description} completed.`);

    const launches = model.requests('main')[1]!.view.messages.filter(message => message.role === 'tool');
    for (const [callId, notice, report, other] of [
      ['lint', lintNotice, lintReport, auditReport],
      ['audit', auditNotice, auditReport, lintReport],
    ] as const) {
      const receipts = launches.filter(message => message.callId === callId);
      expect(receipts, `${callId} 只收到一条启动回执`).toHaveLength(1);
      const taskId = /^task_id: (\S+)$/m.exec(receipts[0]!.text)?.[1];
      const agentId = /^agent_id: (\S+)$/m.exec(receipts[0]!.text)?.[1];
      if (!taskId || !agentId) throw new Error(`Missing task or agent ID in ${callId} receipt`);
      expect(notice, `${callId} 的通知属于启动时返回的任务`).toContain(`source_id="${taskId}"`);
      expect(notice, `${callId} 的通知指向原助手`).toContain(`agent_id="${agentId}"`);
      expect(notice.split(report).length - 1, `${callId} 的完整报告只到达一次`).toBe(1);
      expect(notice, `${callId} 的通知不夹带另一份报告`).not.toContain(other);
    }
    expect(auditLane.requests().map((request) => request.texts('tool').length), '审计子 agent 收到一次命令执行结果').toEqual([0, 1]);
    expect(model.requests('main').map((request) => request.state), '启动与汇报请求均完成，未被产品取消').toEqual(['finished', 'finished', 'finished', 'finished']);
  },
);
