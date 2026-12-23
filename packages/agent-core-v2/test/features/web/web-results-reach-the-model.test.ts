import { call, say } from '@moonshot-ai/testkit/model';
import { createKimiServices } from '@moonshot-ai/testkit/services';
import { afterEach, expect, it as base, vi } from 'vitest';

import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const ORIGIN = 'https://web.example.test/v1';
const RESULTS = [
  { title: 'Release notes', url: 'https://docs.example.test/release', snippet: 'Version 3 drops the old flag.' },
  { title: 'Upgrade guide', url: 'https://docs.example.test/upgrade', snippet: 'Rename the flag before upgrading.' },
  { title: 'Known issues', url: 'https://docs.example.test/issues', snippet: 'The old flag is ignored without a warning.' },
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
  for (const { title, url, snippet } of RESULTS) {
    expect(found).toContain(`Title: ${title}\n`);
    expect(found).toContain(`URL: ${url}\n`);
    expect(found).toContain(`Snippet: ${snippet}\n`);
  }
  expect(afterFetch!.texts('tool').at(-1)).toContain(PAGE);
  expect(services.requests('search').map((request) => request.json)).toEqual([expect.objectContaining({ text_query: 'old flag removed' })]);
  expect(services.requests('fetch').map((request) => request.json)).toEqual([{ url: RESULTS[1]!.url }]);
  services.verify();
});
