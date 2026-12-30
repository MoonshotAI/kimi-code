import { kimiModelOptions, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const SIDE_QUESTION = 'How long does a build take?';
const SIDE_REPLY = 'A build takes about ten minutes.';

scenario(
  'keeps the prompt cache prefix when the user asks a side question with /btw and goes back to the main conversation, and the side request reuses that prefix',
  {
    // On k3.1-pro a side question does not reuse the prompt cache of the conversation yet, which fails the closing checks.
    provider: kimiModelOptions('k3.2-flash'),
    except: { acp: 'ACP has no side question: an editor can only send /btw as a prompt, which the agent answers with "Unknown ACP command: /btw".' },
  },
  async ({ product, model }) => {
    model.script(say('The build uses pnpm.'), say('Run pnpm install first.'));
    model.lane('subagent').script(say(SIDE_REPLY));
    await product.send('Which package manager does the build use?');
    await product.waitIdle();
    await product.expectReply('The build uses pnpm.');

    await product.btw(SIDE_QUESTION, SIDE_REPLY);

    await product.send('What should I run first?');
    await product.waitIdle();
    await product.expectReply('Run pnpm install first.');

    const requests = model.requests('main');
    expect(requests, '旁支问题不占主通道，两轮主对话共两次请求').toHaveLength(2);
    expect(requests[1]?.texts('user'), '回到主对话后，不把旁支问题混入用户历史').not.toContain(SIDE_QUESTION);
    expect(requests[1]?.texts('assistant'), '回到主对话后，只保留原主对话的回答').toEqual(['The build uses pnpm.']);
    expect(requests[1]?.view.system, '问旁支问题不改主对话的系统提示词').toBe(requests[0]?.view.system);
    expect(requests[1]?.tools, '问旁支问题不改主对话的工具列表').toEqual(requests[0]?.tools);

    const entries = model.promptCache();
    const main = entries.filter((entry) => entry.role === 'main');
    expect(main.map((entry) => entry.baseline), '回到主对话后仍接续原主通道的缓存前缀').toEqual([undefined, main[0]?.request]);
    expect(entries.every((entry) => entry.break === undefined), '主对话和旁支问题都没有打断提示词缓存').toBe(true);
    const side = entries.filter((entry) => entry.role === 'subagent');
    expect(side, '旁支问题只产生一次子 agent 请求').toHaveLength(1);
    expect(side[0]?.request, '旁支请求发生在主对话首轮请求之后').toBeGreaterThan(main[0]?.request ?? Number.POSITIVE_INFINITY);
    expect(side[0]?.reusedFrom, '旁支请求复用主对话首轮请求的缓存').toBe(main[0]?.request);
    expect(side[0]?.reusedTokens, '旁支请求完整复用主对话首轮请求的缓存前缀').toBeGreaterThanOrEqual(main[0]?.totalTokens ?? Number.POSITIVE_INFINITY);
  },
);
