import { say } from '@moonshot-ai/testkit/model';

import { expect, scenario, usableTools } from '../../support/scenario';

const BROWSER_TOOL = 'mcp__desktop_browser__run';
const TURNED_OFF = 'built-in browser is turned off';
const AVAILABLE = 'built-in browser is available';

scenario(
  'keeps the tool list and the prompt cache prefix when the user turns agent control of the built-in browser off and on again',
  { onlyOn: ['desktop'], reason: 'Only the Desktop app has a built-in browser that agents control.' },
  async ({ product, model }) => {
    model.script(say('The browser is ready.'), say('The browser is off.'), say('The browser is back.'));
    await product.send('Can you use the browser?');
    await product.waitIdle();
    await product.expectReply('The browser is ready.');

    await product.setBrowserControl('off');
    await product.send('Can you still use the browser?');
    await product.waitIdle();
    await product.expectReply('The browser is off.');

    await product.setBrowserControl('on');
    await product.send('And now?');
    await product.waitIdle();
    await product.expectReply('The browser is back.');

    const requests = model.requests('main');
    expect(requests, '前提：浏览器控制开关前后共三次主通道请求').toHaveLength(3);
    expect(usableTools(requests[0]!), '关闭前，模型已能使用内置浏览器控制工具').toContain(BROWSER_TOOL);
    expect(requests[1]?.remindersSinceReply.join('\n'), '关闭后，提醒模型内置浏览器已停用').toContain(TURNED_OFF);
    expect(requests[2]?.remindersSinceReply.join('\n'), '重新开启后，提醒模型内置浏览器已可用').toContain(AVAILABLE);
    expect(requests.map((request) => request.tools), '关闭再开启浏览器控制不改工具列表').toEqual(requests.map(() => requests[0]?.tools));
    expect(requests.map((request) => request.view.system), '关闭再开启浏览器控制不改系统提示词').toEqual(requests.map(() => requests[0]?.view.system));
    const main = model.promptCache().filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '浏览器控制开关后，主通道逐次接续缓存前缀').toEqual([undefined, main[0]?.request, main[1]?.request]);
    expect(main.every((entry) => entry.break === undefined), '关闭再开启浏览器控制没有打断提示词缓存').toBe(true);
  },
);
