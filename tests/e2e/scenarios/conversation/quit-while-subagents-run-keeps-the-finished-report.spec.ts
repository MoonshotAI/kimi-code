import { agent, bash, batch, held, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the earlier answer and the report of the subagent that finished when the user quits while another one works, starts neither again, and carries on when asked',
  {},
  async ({ product, model, workspace }) => {
    const lint = { prompt: 'Lint the sources and report.', description: 'Lint sources' };
    const audit = { prompt: 'Audit the files and report.', description: 'Audit files' };
    const again = { prompt: 'Finish the audit and report.', description: 'Finish audit' };
    const earlier = 'The project has nine files.';
    const prompt = 'Lint and audit at the same time.';
    model.script(say(earlier), batch(agent(lint, { id: 'lint' }), agent(audit, { id: 'audit' })));
    const linting = model.scriptFor(lint.prompt, say('Lint report: two unused files.'));
    const auditing = model.scriptFor(audit.prompt, bash('echo audited >> audit.log'), held('auditing', say('Never said.')));

    await product.send('How big is the project?');
    await product.waitIdle();
    await product.expectReply(earlier);
    await product.send(prompt);
    await expect.poll(() => linting.requests()[0]?.state, { message: '先做完的子 agent 已经交了报告' }).toBe('finished');
    await product.approve();
    const cut = await model.hold('auditing').reached();
    await product.restartDuringTurn();
    expect(cut.state, '退出时还在工作的子 agent 停下').toBe('aborted');
    await product.waitIdle();
    await product.expectTranscript(earlier);
    await product.expectTranscript(prompt);
    expect([model.requests('main').length, linting.requests().length, auditing.requests().length], '重开后等用户说话，不自己接着做').toEqual([2, 1, 2]);

    model.script(agent(again), say('Both are done.'));
    model.scriptFor(again.prompt, say('Audit report: all good.'));
    await product.send('Go on.');
    await product.waitIdle();
    await product.expectReply('Both are done.');
    const [, , next, last] = model.requests('main');
    expect(next!.texts('assistant').filter((text) => text.includes(earlier)), '模型仍能看到之前那一轮的回答').toHaveLength(1);
    expect(next!.texts('user').filter((text) => text === prompt), '被打断的那句话只发一次').toHaveLength(1);
    const results = next!.texts('tool');
    expect(results, '两个子 agent 各有一个结果').toHaveLength(2);
    expect(results[0], '模型仍能看到已经做完的子 agent 的报告').toContain('Lint report: two unused files.');
    expect(results[1], '模型知道另一个没有做完').toContain('ERROR');
    expect(last!.texts('tool').at(-1), '重新派出的子 agent 交回了报告').toContain('Audit report: all good.');
    expect([linting.requests().length, auditing.requests().length], '关掉之前的两个子 agent 没有重新开始').toEqual([1, 2]);
    await workspace.expectFile('audit.log', 'audited\n');
  },
);
