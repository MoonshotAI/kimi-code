import { describe, expect, it } from 'bun:test';

import type { IConfigService } from '#/app/config/config';
import { ClaudeCodeBackend } from '#/session/subagent/backend/claudeCodeBackend';
import type { SubagentBackendResult } from '#/session/subagent/backend/subagentBackend';

function makeConfig(): IConfigService {
  return {
    _serviceBrand: undefined,
    get: () => undefined,
  } as unknown as IConfigService;
}

function stopReasonOf(outcome: SubagentBackendResult | { stopReason: string }): string {
  return outcome.stopReason;
}

function hungAfter(timeoutMs: number): Promise<{ stopReason: string }> {
  return new Promise<{ stopReason: string }>((resolve) => {
    setTimeout(() => {
      resolve({ stopReason: 'hung' });
    }, timeoutMs);
  });
}

describe('ClaudeCodeBackend', () => {
  it('settles as aborted when the request signal is already aborted', async () => {
    const backend = new ClaudeCodeBackend(makeConfig());
    const controller = new AbortController();
    controller.abort();
    const run = await backend.start({
      prompt: 'do the thing',
      cwd: '/ws',
      signal: controller.signal,
    });
    const outcome = await Promise.race([
      run.result.then(
        (value) => value,
        (error: unknown) => ({ stopReason: `rejected: ${String(error)}` }),
      ),
      hungAfter(5_000),
    ]);
    expect(stopReasonOf(outcome)).toBe('aborted');
    await run.dispose();
  }, 20_000);
});
