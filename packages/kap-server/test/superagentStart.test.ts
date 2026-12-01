import { describe, expect, it } from 'bun:test';

import type { ISuperAgentService } from '@moonshot-ai/agent-core-v2';

import { startSuperAgentInBackground } from '../src/routes/superagent';

interface Warning {
  readonly bindings: Record<string, unknown>;
  readonly message: string;
}

function makeLogger(): {
  readonly logger: { warn(bindings: Record<string, unknown>, message: string): void };
  readonly warnings: Warning[];
} {
  const warnings: Warning[] = [];
  return {
    logger: {
      warn: (bindings: Record<string, unknown>, message: string) => {
        warnings.push({ bindings, message });
      },
    },
    warnings,
  };
}

function serviceWith(start: () => Promise<void>): ISuperAgentService {
  return { start } as unknown as ISuperAgentService;
}

describe('superagent background start', () => {
  it('returns before a slow start settles and resolves once it does', async () => {
    let settled = false;
    const service = serviceWith(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            settled = true;
            resolve();
          }, 25);
        }),
    );
    const { logger, warnings } = makeLogger();

    const pending = startSuperAgentInBackground(service, logger);

    expect(pending).toBeInstanceOf(Promise);
    expect(settled).toBe(false);
    await pending;
    expect(settled).toBe(true);
    expect(warnings).toEqual([]);
  });

  it('does not wait for a start that never settles', async () => {
    const service = serviceWith(() => new Promise<void>(() => undefined));
    const { logger, warnings } = makeLogger();

    const pending = startSuperAgentInBackground(service, logger);
    await Promise.resolve();

    expect(pending).toBeInstanceOf(Promise);
    expect(warnings).toEqual([]);
  });

  it('warns and resolves when the start rejects', async () => {
    const service = serviceWith(() => Promise.reject(new Error('superagent.no_workspace: none')));
    const { logger, warnings } = makeLogger();

    await startSuperAgentInBackground(service, logger);

    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain('superagent failed to start');
    expect(warnings[0]?.bindings['err']).toBe('superagent.no_workspace: none');
  });

  it('warns and resolves when the start throws synchronously', async () => {
    const service = serviceWith(() => {
      throw new Error('boom');
    });
    const { logger, warnings } = makeLogger();

    await startSuperAgentInBackground(service, logger);

    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.bindings['err']).toBe('boom');
  });
});
