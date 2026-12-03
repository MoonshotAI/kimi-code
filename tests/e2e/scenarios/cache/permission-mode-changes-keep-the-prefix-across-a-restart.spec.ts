import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

scenario(
  'keeps the prompt cache prefix across a restart after the user turned the Never Ask permission mode on and off between turns',
  {},
  async ({ product, model }) => {
    model.script(say('Hello there.'), say('I will go on without asking.'), say('I will ask first again.'), say('Still the same conversation.'));
    await product.send('Hello.');
    await product.waitIdle();
    await product.expectReply('Hello there.');

    await product.setPermissionMode('auto');
    await product.send('I will be away, keep going on your own.');
    await product.waitIdle();
    await product.expectReply('I will go on without asking.');

    await product.setPermissionMode('manual');
    await product.send('I am back, ask me first again.');
    await product.waitIdle();
    await product.expectReply('I will ask first again.');

    await product.restart();
    await product.send('Are we still in the same conversation?');
    await product.waitIdle();
    await product.expectReply('Still the same conversation.');

    const requests = model.requests('main');
    expect(requests).toHaveLength(4);
    const reminders = requests.map((request) => request.remindersSinceReply.join('\n'));
    expect(reminders[0]).not.toContain('Auto permission mode');
    expect(reminders[1]).toContain('Auto permission mode is active');
    expect(reminders[2]).toContain('Auto permission mode is no longer active');
    expect(requests.map((request) => request.view.system)).toEqual(requests.map(() => requests[0]?.view.system));
    expect(requests.map((request) => request.tools)).toEqual(requests.map(() => requests[0]?.tools));
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline)).toEqual([undefined, ...main.slice(0, -1).map((entry) => entry.request)]);
    expect(main.every((entry) => entry.break === undefined)).toBe(true);
  },
);
