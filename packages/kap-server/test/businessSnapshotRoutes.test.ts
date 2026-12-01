import { describe, expect, it } from 'bun:test';

import type { Scope } from '@moonshot-ai/agent-core-v2';

import { registerBusinessSnapshotRoutes } from '../src/transport/businessSnapshotRoutes';
import type { RouteHost } from '../src/transport/serviceDispatcherRoutes';

type Handler = (req: unknown, reply: unknown) => Promise<unknown>;

function register(core: unknown): Map<string, Handler> {
  const routes = new Map<string, Handler>();
  const app = {
    get(path: string, handler: Handler) {
      routes.set(path, handler);
      return undefined;
    },
    post(path: string, handler: Handler) {
      routes.set(path, handler);
      return undefined;
    },
  };
  registerBusinessSnapshotRoutes(app as unknown as RouteHost, core as Scope, '/api/v1/debug');
  return routes;
}

describe('business snapshot routes', () => {
  it('logs the failure and never sends a stack trace', async () => {
    const failure = new Error('snapshot exploded');
    const core = {
      accessor: {
        get: () => ({
          snapshot: () => {
            throw failure;
          },
        }),
      },
    };
    const routes = register(core);
    const handler = routes.get('/api/v1/debug/workspaces');
    expect(handler).toBeDefined();

    const logged: { obj: unknown; msg: string }[] = [];
    const req = {
      id: 'req-1',
      params: {},
      log: {
        info: () => {},
        warn: () => {},
        error: (obj: unknown, msg: string) => {
          logged.push({ obj, msg });
        },
      },
    };
    const payload = await handler!(req, { send: (value: unknown) => value });

    expect(JSON.stringify(payload)).not.toContain('"stack"');
    expect(logged).toHaveLength(1);
    expect((logged[0]?.obj as { err?: unknown }).err).toBe(failure);
  });
});
