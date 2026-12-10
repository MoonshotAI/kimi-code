import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'opens the dashboard and resumes the same conversation',
  { onlyOn: ['desktop', 'web'], reason: 'Desktop and Web have a dashboard in the sidebar.' },
  async ({ product, model, workspace }) => {
    const prompt = 'Acknowledge this workspace.';
    model.script(say('Workspace ready.'), say('Welcome back.'));
    await product.send(prompt);
    await product.waitIdle();
    await product.expectReply('Workspace ready.');
    await product.openDashboard('empty');
    await product.openSession(prompt);
    await product.expectReply('Workspace ready.');
    expect(model.requests('main'), '打开看板再返回会话没有重复发送消息').toHaveLength(1);
    expect(model.requests('main')[0]?.texts('user').join('\n'), '模型收到用户最初发给这个工作区的消息').toContain(prompt);
    await product.send('Confirm that our conversation resumed.');
    await product.waitIdle();
    await product.expectReply('Welcome back.');
    expect(model.requests('main'), '返回会话后的追问只发送一次').toHaveLength(2);
    expect(model.requests('main')[1]?.texts('assistant').join('\n'), '从看板返回会话后模型仍收到此前的回答').toContain('Workspace ready.');
    await workspace.expectMissing('.kimi/market-cards');
  },
);
