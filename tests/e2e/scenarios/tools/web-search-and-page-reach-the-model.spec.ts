import { call, say } from '@moonshot-ai/testkit/model';

import { expect, scenario } from '../../support/scenario';

const RESULTS = [
  { title: 'Release notes', url: 'https://docs.example.com/release', snippet: 'Version 3 removes the legacy switch.' },
  { title: 'Upgrade guide', url: 'https://docs.example.com/upgrade', snippet: 'What to change before you upgrade.' },
  { title: 'Known issues', url: 'https://docs.example.com/issues', snippet: 'The legacy switch is ignored without a warning.' },
] as const;
const GUIDE = RESULTS[1].url;
const PAGE = `# Upgrade guide\n\n${Array.from({ length: 80 }, (_, index) => `${String(index + 1)}. Rename setting number ${String(index + 1)}.`).join('\n')}\n`;

scenario(
  'searches the web with the signed-in account, opens a page it found, and still has both after a restart',
  { kimiAccount: 'only', accountWeb: { searchResults: RESULTS, webPages: { [GUIDE]: PAGE } } },
  async ({ product, model, kimi }) => {
    const question = 'How do I move to version 3?';
    model.script(
      call('WebSearch', { query: 'version 3 upgrade' }),
      call('FetchURL', { url: GUIDE }),
      say('Rename all eighty settings first.'),
      say('The last one is setting eighty.'),
    );

    await product.signIn();
    await product.send(question);
    await product.waitIdle();
    await product.expectReply('Rename all eighty settings first.');
    await product.restart();
    await product.send('Which one comes last?');
    await product.waitIdle();
    await product.expectReply('The last one is setting eighty.');

    const requests = model.requests('main');
    expect(requests.map((request) => request.state), '搜索、打开网页和追问的请求都正常完成').toEqual(Array.from({ length: 4 }, () => 'finished'));
    const found = requests[1]?.texts('tool').at(-1);
    for (const { title, url, snippet } of RESULTS) {
      expect(found, `模型收到搜索结果《${title}》的标题、地址和摘要`).toEqual(expect.stringMatching(new RegExp(`${title}[^]*${url}[^]*${snippet}`)));
    }
    expect(requests[2]?.texts('tool').at(-1), '模型收到整页内容，从第一条到最后一条').toContain(PAGE.trimEnd());
    const kept = requests[3]?.texts('tool') ?? [];
    expect(kept, '重启后追问仍带着搜索结果和网页内容').toEqual([found, expect.stringContaining(PAGE.trimEnd())]);
    expect(kimi.requests('search').map((request) => request.json), '搜索词原样交给搜索服务，只搜一次').toEqual([expect.objectContaining({ text_query: 'version 3 upgrade' })]);
    expect(kimi.requests('fetch').map((request) => request.json), '只打开模型要的那一页').toEqual([{ url: GUIDE }]);
    expect([...new Set([...kimi.requests('search'), ...kimi.requests('fetch')].map((request) => request.accessToken))], '搜索和打开网页都用这次登录的令牌').toEqual([kimi.accessToken]);
  },
);
