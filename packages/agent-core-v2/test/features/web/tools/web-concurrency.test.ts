import { createControlledPromise } from '@antfu/utils';
import { expect, it, onTestFinished, vi } from 'vitest';

import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { ToolScheduler } from '#/agent/toolExecutor/toolScheduler';
import { IWebFetchService } from '#/features/web/app/web';
import { IWebSearchProviderService } from '#/features/web/app/webSearch/webSearch';
import { appService, openTestAgent } from '../../../harness/agent';
import { toolResultText } from '../../../tools/fixtures/execute-tool';

it('leases FetchURL and WebSearch together in the same step and completes both calls', async () => {
  const gate = createControlledPromise<void>();
  const url = 'https://example.com/page';
  const fetch = vi.fn(async () => {
    await gate;
    return { content: 'page body', kind: 'extracted' as const };
  });
  const search = vi.fn(async () => {
    await gate;
    return [{ title: 'Example', url, snippet: 'search result' }];
  });
  const agent = await openTestAgent(
    appService(IWebFetchService, { _serviceBrand: undefined, getUrlFetcher: () => ({ fetch }) }),
    appService(IWebSearchProviderService, {
      _serviceBrand: undefined,
      hasWebSearchProvider: () => true,
      getWebSearchProvider: () => ({ search }),
    }),
  );
  onTestFinished(() => agent.dispose());
  const lease = vi.spyOn(ToolScheduler.prototype, 'lease');
  onTestFinished(() => lease.mockRestore());
  const service = agent.get(IAgentToolExecutorService);
  const step = { origin: 'loop', turnId: 1, step: 1 } as const;
  const page = service.executor.execute({
    type: 'function', id: 'fetch', name: 'FetchURL', arguments: JSON.stringify({ url }),
  }, step);
  const results = service.executor.execute({
    type: 'function', id: 'search', name: 'WebSearch', arguments: JSON.stringify({ query: 'example' }),
  }, step);
  onTestFinished(() => {
    service.release(page.taskId);
    service.release(results.taskId);
  });

  try {
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(search).toHaveBeenCalledTimes(1);
    });
    expect(lease.mock.calls.map(([safe]) => safe)).toEqual([true, true]);
    expect(lease.mock.contexts[0]).toBe(lease.mock.contexts[1]);
    expect(page.snapshot().prepared).toMatchObject({ concurrencySafe: true });
    expect(results.snapshot().prepared).toMatchObject({ concurrencySafe: true });
  } finally {
    gate.resolve();
  }

  const [fetched, found] = await Promise.all([page.wait(), results.wait()]);
  expect(fetched.outcome.type).toBe('success');
  expect(found.outcome.type).toBe('success');
  expect(toolResultText(fetched)).toContain('page body');
  expect(toolResultText(found)).toContain('Snippet: search result');
});
