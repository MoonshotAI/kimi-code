import { call, say } from '@moonshot-ai/testkit/model';
import { createKimiServices } from '@moonshot-ai/testkit/services';
import { afterEach, expect, it as base, vi } from 'vitest';

import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const ORIGIN = 'https://web.example.test/v1';
const RESULTS = [
  { title: 'Release notes', site_name: 'Project releases', date: '2025-11-02', url: 'https://docs.example.test/release', snippet: 'Version 3 drops the old flag.' },
  { title: 'Upgrade guide', url: 'https://docs.example.test/upgrade', snippet: 'Rename the flag before upgrading.' },
  { title: 'Known issues', site_name: 'Issue tracker', date: '2026-05-14', url: 'https://issues.example.test/3', snippet: 'The old flag is ignored without a warning.' },
];
const PAGE = Array.from({ length: 200 }, (_, index) => `Step ${String(index + 1)}: rename flag number ${String(index + 1)}.`).join('\n');

const it = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures({
    initialConfig: {
      services: {
        moonshotSearch: { baseUrl: `${ORIGIN}/search`, apiKey: 'YOUR_API_KEY' },
        moonshotFetch: { baseUrl: `${ORIGIN}/fetch`, apiKey: 'YOUR_API_KEY' },
      },
    },
  }),
);

afterEach(() => {
  vi.unstubAllGlobals();
});

it('gives the model every search result, then the whole page it opens', async ({ agent: ctx, model }) => {
  const services = createKimiServices({ searchResults: RESULTS, webPages: { [RESULTS[1]!.url]: PAGE } });
  vi.stubGlobal('fetch', services.fetch);
  await ctx.rpc.setPermission({ mode: 'yolo' });
  model.script(
    call('WebSearch', { query: 'old flag removed' }),
    call('FetchURL', { url: RESULTS[1]!.url }),
    say('Rename the flag first.'),
  );

  await ctx.rpc.prompt({ input: [{ type: 'text', text: 'How do I upgrade?' }] });
  await ctx.untilTurnEnd();

  const [, afterSearch, afterFetch] = model.requests();
  const found = afterSearch!.texts('tool').at(-1)!;
  const results = found.split(/^---$/m);
  for (const { title, url, snippet, site_name: site, date } of RESULTS) {
    const result = results.find((entry) => entry.includes(`URL: ${url}\n`));
    expect(result, url).toContain(`Title: ${title}\n`);
    expect(result, url).toContain(`Snippet: ${snippet}\n`);
    expect(result?.match(/^Site: (.+)$/m)?.[1], url).toBe(site);
    expect(result?.match(/^Date: (.+)$/m)?.[1], url).toBe(date);
  }
  expect(afterFetch!.texts('tool').at(-1)).toContain(PAGE);
  expect(services.requests('search').map((request) => request.json)).toEqual([expect.objectContaining({ text_query: 'old flag removed' })]);
  expect(services.requests('fetch').map((request) => request.json)).toEqual([{ url: RESULTS[1]!.url }]);
  services.verify();
});
