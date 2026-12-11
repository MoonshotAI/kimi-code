import {
  createDecorator,
  Feature,
  IFeatureManager,
  LifecycleScope,
  Service,
  createAppScope,
} from '@moonshot-ai/agent-core-v2';
import { describe, expect, it } from 'vitest';

import { describeAllChannels, resolveChannelRoute } from '../src/transport/channelRegistry';

describe('channelRegistry', () => {
  it('describes only real DI scopes from the explicit route allowlist', () => {
    const channels = describeAllChannels();
    const scopes = new Set(channels.map((channel) => channel.scope));
    expect(scopes).toEqual(new Set(['app', 'session', 'agent']));
    expect(channels.some((channel) => channel.name === 'featureManager')).toBe(false);
  });

  it('resolves contributed services from the current core only', async () => {
    const id = createDecorator<unknown>('test-contributed-service');
    class TestService extends Service {}
    class TestFeature extends Feature {
      constructor() {
        super();
        this.contributeService(LifecycleScope.Agent, id, TestService);
      }
    }
    const first = createAppScope();
    const second = createAppScope();
    const firstManager = first.accessor.get(IFeatureManager);
    const secondManager = second.accessor.get(IFeatureManager);
    firstManager.provideUnit(TestFeature);
    secondManager.provideUnit(TestFeature);

    expect(resolveChannelRoute(first, String(id))?.id).toBe(id);
    expect(resolveChannelRoute(second, String(id))?.id).toBe(id);

    await firstManager.unprovideUnit('TestFeature');
    expect(resolveChannelRoute(first, String(id))).toBeUndefined();
    expect(resolveChannelRoute(second, String(id))?.id).toBe(id);

    await secondManager.unprovideUnit('TestFeature');
    expect(resolveChannelRoute(second, String(id))).toBeUndefined();
    first.dispose();
    second.dispose();
  });
});
