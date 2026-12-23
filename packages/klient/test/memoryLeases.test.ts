import { IAgentLifecycleService, IConfigService, ISessionManager } from '@moonshot-ai/agent-core-v2';
import { AgentAccess } from '@moonshot-ai/agent-core-v2/session/agentLifecycle/agentAccess';
import { removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { expect, it } from 'vitest';
import { createMemoryDispatcher } from '../src/transports/memory/dispatcher.js';
import { makeEngine } from './helpers/engine.js';

it('holds the agent through async calls and releases it on stream and listener teardown', async () => {
  const { app, homeDir } = await makeEngine();
  try {
    const session = await app.accessor.get(ISessionManager).create({ workDir: homeDir });
    const lifecycle = session.accessor.get(IAgentLifecycleService);
    const access = new AgentAccess(lifecycle);
    const agentId = 'child';
    const scope = { sessionId: session.id, agentId };
    await lifecycle.create({ agentId });
    const dispatcher = createMemoryDispatcher(app);
    const held = () => access.held(agentId);
    let notifyAttached!: () => void;
    const attached = new Promise<void>((resolve) => { notifyAttached = resolve; });
    Object.assign(app.accessor.get(IConfigService), {
      onProbe() {
        notifyAttached();
        return { dispose() {} };
      },
      async probe() {
        await Promise.resolve();
        return held();
      },
      async *values() {
        yield held();
      },
    });
    expect(await dispatcher.call(scope, 'configService', 'probe', [])).toBe(true);
    expect(held()).toBe(false);
    await expect(dispatcher.call(scope, 'missing', 'get', [])).rejects.toMatchObject({ code: 40001 });
    expect(held()).toBe(false);
    const stream = () => dispatcher.stream(scope, 'configService', 'values', [])[Symbol.asyncIterator]();
    for (const cancel of [true, false]) {
      const iterator = stream();
      expect(await iterator.next()).toEqual({ done: false, value: true });
      expect(held()).toBe(true);
      const final = cancel ? await iterator.return?.() : await iterator.next();
      expect(final?.done).toBe(true);
      expect(held()).toBe(false);
    }
    const missing = dispatcher.stream(scope, 'configService', 'missing', [])[Symbol.asyncIterator]();
    await expect(missing.next()).rejects.toMatchObject({ code: 40001 });
    expect(held()).toBe(false);
    const invalid = new Promise<Error>((resolve) => {
      dispatcher.listen(scope, { kind: 'stream', name: 'missing' }, () => {}, resolve);
    });
    await expect(invalid).resolves.toMatchObject({ code: 40001 });
    expect(held()).toBe(false);
    const listener = dispatcher.listen(scope, { kind: 'emitter', service: 'configService', event: 'onProbe' }, () => {});
    await attached;
    expect(held()).toBe(true);
    listener.dispose();
    expect(held()).toBe(false);
    const released = new Promise<void>((resolve) => access.onLastRelease(() => resolve()));
    dispatcher.listen(scope, { kind: 'stream', name: 'events' }, () => {}).dispose();
    await released;
    expect(held()).toBe(false);
    for (const late of [stream(), dispatcher.stream(scope, 'modelResolver', 'generate', [])[Symbol.asyncIterator]()]) {
      const pending = late.next();
      await late.return?.();
      expect((await pending).done).toBe(true);
    }
    expect(held()).toBe(false);
    access.dispose();
  } finally {
    app.dispose();
    await removeDirectory(homeDir);
  }
});
