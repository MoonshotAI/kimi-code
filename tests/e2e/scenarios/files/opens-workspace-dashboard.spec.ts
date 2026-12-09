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
    expect(model.requests('main')).toHaveLength(1);
    expect(model.requests('main')[0]?.texts('user').join('\n')).toContain(prompt);
    await product.send('Confirm that our conversation resumed.');
    await product.waitIdle();
    await product.expectReply('Welcome back.');
    expect(model.requests('main')).toHaveLength(2);
    expect(model.requests('main')[1]?.texts('assistant').join('\n')).toContain('Workspace ready.');
    await workspace.expectMissing('.kimi/market-cards');
  },
);
