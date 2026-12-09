// @vitest-environment jsdom
import { createApp, h, nextTick, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { useCacheHintPreference } from '@moonshot-ai/app-client/composables';

import {
  useCacheHint,
  type CacheHintDeps,
  type CacheHintPayload,
} from '../../src/renderer/composables/useCacheHint';

const apiMocks = vi.hoisted(() => ({
  getClientConfig: vi.fn<(name: string) => Promise<unknown>>(),
}));

vi.mock('../../src/renderer/api', () => ({
  getKimiWebApi: () => ({
    getClientConfig: apiMocks.getClientConfig,
  }),
}));

const CONFIG = {
  version: 1,
  config: {
    'kimi-k2': { min_tokens_to_hint: 1_000, cache_duration: 600 },
  },
};

let app: App | undefined;
let host: HTMLDivElement | undefined;

function deps(overrides: Partial<CacheHintDeps> = {}): CacheHintDeps {
  return {
    sessionId: () => 'ses-1',
    sessionLoading: () => false,
    working: () => false,
    contextTokens: () => 4_000,
    modelId: () => 'kimi-k2',
    activeWorkspaceId: () => 'ws-1',
    updatedAt: () => new Date(Date.now() - 3_600_000).toISOString(),
    submit: vi.fn<(payload: CacheHintPayload) => void>(),
    clearComposer: vi.fn<() => void>(),
    compact: vi.fn<() => Promise<'sent'>>().mockResolvedValue('sent'),
    startSessionAndSend: vi.fn<(workspaceId: string, payload: CacheHintPayload) => Promise<boolean>>().mockResolvedValue(true),
    openNewSessionDraft: vi.fn<(workspaceId: string) => boolean>().mockReturnValue(true),
    notify: vi.fn<(input: { severity: 'info' | 'warning'; title: string }) => void>(),
    ...overrides,
  };
}

function mount(input: CacheHintDeps) {
  let cache: ReturnType<typeof useCacheHint> | null = null;
  const Harness = {
    setup() {
      cache = useCacheHint(input);
      return () => h('div');
    },
  };
  host = document.createElement('div');
  document.body.append(host);
  app = createApp(Harness);
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
  return {
    get cache(): ReturnType<typeof useCacheHint> {
      if (cache === null) throw new Error('cache hint did not mount');
      return cache;
    },
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve();
    await nextTick();
  }
}

beforeEach(() => {
  apiMocks.getClientConfig.mockResolvedValue(CONFIG);
  useCacheHintPreference().setCacheHintEnabled(true);
});

afterEach(() => {
  app?.unmount();
  host?.remove();
  app = undefined;
  host = undefined;
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('useCacheHint', () => {
  it('intercepts an idle submit and sends the message on continue', async () => {
    const input = deps();
    const mounted = mount(input);
    mounted.cache.resetBaseline(new Date(Date.now() - 3_600_000).toISOString());

    const intercepted = mounted.cache.maybeInterceptSubmit({
      text: 'continue this',
      attachments: [],
    });
    await flush();

    expect(mounted.cache.open.value).toBe(true);
    expect(apiMocks.getClientConfig).toHaveBeenCalledWith('estimated_cache_duration', {
      background: true,
    });

    mounted.cache.onSelect('continue');
    await intercepted;
    await flush();

    expect(input.submit).toHaveBeenCalledWith({ text: 'continue this', attachments: [] });
    expect(mounted.cache.open.value).toBe(false);
  });

  it('skips a fresh submit', async () => {
    const input = deps();
    const mounted = mount(input);
    mounted.cache.resetBaseline(new Date().toISOString());

    const intercepted = await mounted.cache.maybeInterceptSubmit({
      text: 'fresh',
      attachments: [],
    });

    expect(intercepted).toBe(false);
    expect(apiMocks.getClientConfig).not.toHaveBeenCalled();
    expect(input.submit).not.toHaveBeenCalled();
  });

  it('compacts before sending and restores the draft when compaction fails', async () => {
    const input = deps({
      compact: vi.fn<() => Promise<undefined>>().mockResolvedValue(undefined),
    });
    const mounted = mount(input);
    mounted.cache.resetBaseline(new Date(Date.now() - 3_600_000).toISOString());

    const intercepted = mounted.cache.maybeInterceptSubmit({ text: 'queued', attachments: [] });
    await flush();
    mounted.cache.onSelect('compact');
    await intercepted;
    await flush();

    expect(input.compact).toHaveBeenCalledTimes(1);
    expect(input.submit).not.toHaveBeenCalled();
    expect(input.notify).toHaveBeenCalledWith({
      severity: 'warning',
      title: expect.stringContaining('Could not compact'),
    });
  });

  it('starts a new session and sends the stashed message', async () => {
    const input = deps();
    const mounted = mount(input);
    mounted.cache.resetBaseline(new Date(Date.now() - 3_600_000).toISOString());

    const intercepted = mounted.cache.maybeInterceptSubmit({ text: 'new task', attachments: [] });
    await flush();
    mounted.cache.onSelect('new');
    await intercepted;
    await flush();

    expect(input.startSessionAndSend).toHaveBeenCalledWith('ws-1', {
      text: 'new task',
      attachments: [],
    });
    expect(input.clearComposer).toHaveBeenCalledTimes(1);
  });

  it('disables future hints on never and still sends the message', async () => {
    const input = deps();
    const mounted = mount(input);
    mounted.cache.resetBaseline(new Date(Date.now() - 3_600_000).toISOString());

    const intercepted = mounted.cache.maybeInterceptSubmit({ text: 'send', attachments: [] });
    await flush();
    mounted.cache.onSelect('never');
    await intercepted;
    await flush();

    expect(useCacheHintPreference().cacheHintEnabled.value).toBe(false);
    expect(input.submit).toHaveBeenCalledTimes(1);
  });

  it('shows the resume hint and opens a new session draft', async () => {
    const input = deps();
    const mounted = mount(input);

    const showing = mounted.cache.maybeShowOnResume();
    await flush();

    expect(mounted.cache.open.value).toBe(true);
    mounted.cache.onSelect('new');
    await showing;
    await flush();

    expect(input.openNewSessionDraft).toHaveBeenCalledWith('ws-1');
  });

  it('does not prompt twice in the same idle cycle', async () => {
    const input = deps();
    const mounted = mount(input);
    mounted.cache.resetBaseline(new Date(Date.now() - 3_600_000).toISOString());

    const first = mounted.cache.maybeInterceptSubmit({ text: 'one', attachments: [] });
    await flush();
    mounted.cache.onSelect('dismiss');
    await first;
    await flush();

    const second = await mounted.cache.maybeInterceptSubmit({ text: 'two', attachments: [] });

    expect(second).toBe(false);
    expect(input.submit).not.toHaveBeenCalled();
  });
});
