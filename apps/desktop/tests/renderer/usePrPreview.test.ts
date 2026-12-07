import { describe, expect, it, vi } from 'vitest';
import {
  createPrPreviewController,
  type PrPreviewBridge,
  type PrPreviewProgress,
  type PrPreviewState,
} from '../../src/renderer/composables/usePrPreview';

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

const ACTIVE_SHA = '90c8b741228f670ec739a902b9c2f4d7c094391c';
const NEXT_SHA = 'aaaaaaa1228f670ec739a902b9c2f4d7c094391c';

function createFakeBridge(initialState?: Partial<PrPreviewState>) {
  let progressListener: ((progress: PrPreviewProgress) => void) | null = null;
  let currentState: PrPreviewState = {
    available: true,
    hostVersion: '1.6.0-canary.42',
    active: null,
    lastRollback: null,
    ...initialState,
  };

  const bridge: PrPreviewBridge = {
    getPrPreviewState: vi.fn(async () => currentState),
    startPrPreview: vi.fn(async () => ({
      status: 'relaunching' as const,
      info: {
        pr: 5970,
        commitSha: NEXT_SHA,
        shortSha: 'aaaaaaa',
        branch: 'feat/pr-preview',
        title: 'feat: preview desktop pull requests',
        builtAt: '2026-12-04T00:00:00Z',
        activatedAt: '2026-12-04T00:01:00Z',
        nativeIncluded: true,
        nativeFallback: false,
      },
    })),
    cancelPrPreviewDownload: vi.fn(async () => undefined),
    exitPrPreview: vi.fn(async () => ({ status: 'relaunching' as const })),
    dismissPrPreviewRollback: vi.fn(async () => {
      currentState = { ...currentState, lastRollback: null };
    }),
    onPrPreviewProgress: vi.fn((cb) => {
      progressListener = cb;
      return () => {
        progressListener = null;
      };
    }),
  };

  return {
    bridge,
    emitProgress: (progress: PrPreviewProgress) => progressListener?.(progress),
  };
}

describe('createPrPreviewController', () => {
  it('stays unavailable when no desktop bridge exists', async () => {
    const controller = createPrPreviewController(undefined);
    await flush();
    expect(controller.available.value).toBe(false);
    await expect(controller.start('5970')).resolves.toEqual({ status: 'unavailable' });
    await expect(controller.exit()).resolves.toEqual({ status: 'unavailable' });
  });

  it('loads state, streams progress, starts, and exits cleanly', async () => {
    const { bridge, emitProgress } = createFakeBridge({
      active: {
        pr: 5970,
        commitSha: ACTIVE_SHA,
        shortSha: '90c8b74',
        branch: 'feat/pr-preview',
        title: 'feat: preview desktop pull requests',
        builtAt: '2026-12-03T00:00:00Z',
        activatedAt: '2026-12-03T00:01:00Z',
        nativeIncluded: false,
        nativeFallback: false,
      },
    });

    const controller = createPrPreviewController(bridge);
    await flush();
    expect(controller.available.value).toBe(true);
    expect(controller.active.value?.pr).toBe(5970);

    emitProgress({ pr: 5970, phase: 'downloading', downloadedBytes: 512, totalBytes: 1024 });
    expect(controller.progress.value).toEqual({
      pr: 5970,
      phase: 'downloading',
      downloadedBytes: 512,
      totalBytes: 1024,
    });

    await expect(controller.start('5970')).resolves.toMatchObject({ status: 'relaunching' });
    await expect(controller.exit()).resolves.toEqual({ status: 'relaunching' });

    controller.dispose();
  });
});
