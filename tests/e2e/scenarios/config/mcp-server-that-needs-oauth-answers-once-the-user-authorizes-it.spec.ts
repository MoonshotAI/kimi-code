import { call, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const PING = { name: 'ping', description: 'Check the issue tracker.', inputSchema: { properties: {}, required: [] }, reply: 'pong from the issue tracker' };

scenario(
  'asks the user to authorize an MCP server that needs OAuth, and once the user approves in the browser hands its tools and answers to the model',
  {
    except: { acp: 'kimi acp hands the authorization link to the editor only as text in the title of the authenticate tool call and opens no browser; ACP has no way to show a link or a button to authorize with.' },
    mcp: { tracker: { oauth: true, tools: [PING] } },
  },
  async ({ product, model }) => {
    model.script(call('mcp__tracker__authenticate', {}), say('The tracker is connected.'), call('mcp__tracker__ping', {}), say('The tracker answered.'));

    await product.send('Connect the issue tracker.');
    await product.approve();
    await product.authorizeMcp('tracker');
    await product.waitIdle();
    await product.expectReply('The tracker is connected.');

    await product.newSession();
    await product.send('Ping the issue tracker.');
    await product.approve();
    await product.waitIdle();
    await product.expectReply('The tracker answered.');

    const requests = model.requests('main');
    expect(requests, '授权、回复，新会话里调用工具、回复：四个请求').toHaveLength(4);
    const tracker = requests.map((request) => request?.tools.filter((tool) => tool.startsWith('mcp__tracker__')));
    expect(tracker[0], '还没授权时，这个 MCP 服务只给模型一个授权工具').toEqual(['mcp__tracker__authenticate']);
    expect(requests[1]?.texts('tool').join('\n'), '用户在浏览器里同意后，授权工具告诉模型授权成功').toContain('authenticated successfully');
    expect(tracker[2], '授权之后的新会话里，模型拿到这个 MCP 服务真正的工具').toEqual(['mcp__tracker__ping']);
    expect(requests[3]?.texts('tool').join('\n'), '模型收到这个 MCP 服务的回答').toContain('pong from the issue tracker');
  },
);
