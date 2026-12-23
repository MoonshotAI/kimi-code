import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';
import type { UpdateStatus } from '../../src/renderer/client/composables';

const mocks = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock('../../src/renderer/lib/track', () => ({ track: mocks.track }));

import { createForcedUpgradeController, desktopMinimumVersion, isForcedUpgradeRequired, resolveForcedUpgradeChannel } from '../../src/renderer/lib/forcedUpgrade';

function setup(overrides: { checkVersion?: string; minimum?: string } = {}) {
  const status = ref<UpdateStatus>({ state: 'idle' });
  const download = vi.fn();
  const install = vi.fn().mockResolvedValue(undefined);
  const check = vi.fn().mockResolvedValue({ outcome: 'available', version: overrides.checkVersion ?? '1.2.0' });
  let now = 0;
  const controller = createForcedUpgradeController({
    currentVersion: '1.1.0',
    supported: true,
    ready: ref(true),
    status,
    fetchPolicy: async () => ({ desktopMinVersion: overrides.minimum ?? '1.2.0' }),
    check,
    download,
    install,
    now: () => now,
  });
  return {
    controller,
    status,
    check,
    download,
    install,
    advance: (ms: number) => { now += ms; },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await nextTick();
    await Promise.resolve();
  }
}

describe('forced upgrade controller', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });

  it('parses the policy and compares stable and prerelease versions', () => {
    expect(desktopMinimumVersion({ desktopMinVersion: '1.2.0' })).toBe('1.2.0');
    expect(desktopMinimumVersion({ desktopMinVersion: 'bad' })).toBeNull();
    expect(isForcedUpgradeRequired('1.1.0', '1.2.0')).toBe(true);
    expect(isForcedUpgradeRequired('1.2.0', '1.2.0')).toBe(false);
    expect(isForcedUpgradeRequired('1.2.0-canary.1', '1.2.0')).toBe(true);
  });

  it('keeps Canary builds on Canary and honors configured channels on latest builds', () => {
    expect(resolveForcedUpgradeChannel('1.2.0-canary.1', 'stable')).toBe('canary');
    expect(resolveForcedUpgradeChannel('1.2.0-canary.1', 'latest')).toBe('canary');
    expect(resolveForcedUpgradeChannel('1.2.0', 'stable')).toBe('stable');
    expect(resolveForcedUpgradeChannel('1.2.0', 'canary')).toBe('canary');
    expect(resolveForcedUpgradeChannel('1.2.0', undefined)).toBe('latest');
  });

  it('resolves stable minimums only from channels.stable without global fallback', () => {
    const policy = {
      desktopMinVersion: '2.0.0',
      channels: { stable: { desktopMinVersion: '1.2.0' } },
    };
    expect(desktopMinimumVersion(policy, 'stable')).toBe('1.2.0');
    expect(desktopMinimumVersion(policy, 'latest')).toBe('2.0.0');
    expect(desktopMinimumVersion({ desktopMinVersion: '2.0.0' }, 'stable')).toBeNull();
    expect(
      desktopMinimumVersion({ channels: { stable: { desktopMinVersion: 'bad' } } }, 'stable'),
    ).toBeNull();
  });

  it('uses the stable minimum and channel from resolved config', async () => {
    const status = ref<UpdateStatus>({ state: 'idle' });
    const channel = ref<'latest' | 'canary' | 'stable'>('stable');
    const controller = createForcedUpgradeController({
      currentVersion: '1.1.0',
      supported: true,
      ready: ref(true),
      status,
      channel,
      fetchPolicy: async () => ({
        desktopMinVersion: '2.0.0',
        channels: { stable: { desktopMinVersion: '1.2.0' } },
      }),
      check: async () => ({ outcome: 'latest' }),
      download: vi.fn(),
      install: vi.fn(),
    });
    await controller.start();
    expect(controller.phase.value).toBe('prompt');
    expect(controller.minimumVersion.value).toBe('1.2.0');
    expect(mocks.track).toHaveBeenCalledWith('forced_upgrade_prompt_shown', expect.objectContaining({
      channel: 'stable',
      minimum_version: '1.2.0',
    }));
    controller.dispose();
  });

  it('evaluates the policy without prompting until asked', async () => {
    const required = setup({ minimum: '1.2.0' });
    await expect(required.controller.evaluate()).resolves.toBe(true);
    expect(required.controller.phase.value).toBe('idle');
    required.controller.prompt();
    expect(required.controller.phase.value).toBe('prompt');
    required.controller.dispose();

    const current = setup({ minimum: '1.0.0' });
    await expect(current.controller.evaluate()).resolves.toBe(false);
    current.controller.dispose();
  });

  it('is never required when forced upgrades are unsupported', async () => {
    const fetchPolicy = vi.fn(async () => ({ desktopMinVersion: '9.0.0' }));
    const controller = createForcedUpgradeController({
      currentVersion: '1.1.0',
      supported: false,
      ready: ref(true),
      status: ref<UpdateStatus>({ state: 'idle' }),
      fetchPolicy,
      check: async () => ({ outcome: 'latest' }),
      download: vi.fn(),
      install: vi.fn(),
    });
    await expect(controller.evaluate()).resolves.toBe(false);
    expect(fetchPolicy).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('waits for resolved config before evaluating the channel-specific policy', async () => {
    const status = ref<UpdateStatus>({ state: 'idle' });
    const ready = ref(false);
    const channel = ref<'latest' | 'canary' | 'stable'>('latest');
    const fetchPolicy = vi.fn(async () => ({
      desktopMinVersion: '2.0.0',
      channels: { stable: { desktopMinVersion: '1.2.0' } },
    }));
    const controller = createForcedUpgradeController({
      currentVersion: '1.1.0',
      supported: true,
      ready,
      status,
      channel,
      fetchPolicy,
      check: async () => ({ outcome: 'latest' }),
      download: vi.fn(),
      install: vi.fn(),
    });

    const required = controller.evaluate();
    await Promise.resolve();
    expect(fetchPolicy).not.toHaveBeenCalled();

    channel.value = 'stable';
    ready.value = true;

    await expect(required).resolves.toBe(true);
    expect(fetchPolicy).toHaveBeenCalledOnce();
    expect(controller.minimumVersion.value).toBe('1.2.0');
    controller.dispose();
  });

  it('reevaluates and clears stale policy state when the channel hot reloads', async () => {
    const status = ref<UpdateStatus>({ state: 'idle' });
    const ready = ref(true);
    const channel = ref<'latest' | 'canary' | 'stable'>('latest');
    const fetchPolicy = vi.fn(async () => ({
      desktopMinVersion: '1.0.0',
      channels: { stable: { desktopMinVersion: '1.2.0' } },
    }));
    const controller = createForcedUpgradeController({
      currentVersion: '1.1.0',
      supported: true,
      ready,
      status,
      channel,
      fetchPolicy,
      check: async () => ({ outcome: 'latest' }),
      download: vi.fn(),
      install: vi.fn(),
    });

    await controller.start();
    expect(controller.phase.value).toBe('idle');

    channel.value = 'stable';
    await settle();
    expect(controller.phase.value).toBe('prompt');
    expect(controller.minimumVersion.value).toBe('1.2.0');

    channel.value = 'latest';
    await settle();
    expect(controller.phase.value).toBe('idle');
    expect(controller.minimumVersion.value).toBe('1.0.0');
    expect(fetchPolicy).toHaveBeenCalledTimes(3);
    controller.dispose();
  });

  it('enables skip after ten seconds and does not persist it', async () => {
    const { controller, advance } = setup();
    await controller.start();
    expect(controller.phase.value).toBe('prompt');
    expect(mocks.track).toHaveBeenCalledWith('forced_upgrade_prompt_shown', expect.objectContaining({
      client: 'desktop',
      minimum_version: '1.2.0',
    }));

    controller.skip();
    expect(controller.phase.value).toBe('prompt');
    advance(10_000);
    await vi.advanceTimersByTimeAsync(250);
    controller.skip();
    expect(controller.phase.value).toBe('skipped');
    expect(mocks.track).toHaveBeenCalledWith('forced_upgrade_action', expect.objectContaining({
      action: 'skip',
      trigger: 'initial',
      waited_ms: 10_000,
    }));
    controller.dispose();
  });

  it('blocks skip while downloading and restores it after a failure', async () => {
    const { controller, status, download, advance } = setup();
    await controller.start();
    await controller.upgrade();
    expect(controller.phase.value).toBe('downloading');
    expect(download).toHaveBeenCalledOnce();
    controller.skip();
    expect(controller.phase.value).toBe('downloading');

    status.value = { state: 'error', message: 'network failed' };
    await nextTick();
    expect(controller.phase.value).toBe('error');
    advance(10_000);
    await vi.advanceTimersByTimeAsync(250);
    controller.skip();
    expect(controller.phase.value).toBe('skipped');
    expect(mocks.track).toHaveBeenCalledWith('forced_upgrade_action', expect.objectContaining({
      action: 'skip',
      trigger: 'error',
    }));
    controller.dispose();
  });

  it('rejects an insufficient target before downloading', async () => {
    const { controller, download, advance } = setup({ checkVersion: '1.1.5', minimum: '1.2.0' });
    await controller.start();
    await controller.upgrade();
    expect(controller.phase.value).toBe('error');
    expect(controller.lastErrorClass.value).toBe('target_below_minimum');
    expect(download).not.toHaveBeenCalled();
    advance(10_000);
    await vi.advanceTimersByTimeAsync(250);
    controller.skip();
    expect(controller.phase.value).toBe('skipped');
    controller.dispose();
  });

  it('normalizes an unavailable target to the localized error state', async () => {
    const { controller, check, download } = setup();
    check.mockResolvedValue({ outcome: 'latest' });
    await controller.start();
    await controller.upgrade();
    expect(controller.phase.value).toBe('error');
    expect(controller.errorMessage.value).toBe('target_below_minimum');
    expect(controller.lastErrorClass.value).toBe('target_below_minimum');
    expect(download).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('retries a failed check with an incremented attempt', async () => {
    const { controller, check, download } = setup();
    check.mockRejectedValueOnce(new Error('offline'));
    await controller.start();
    await controller.upgrade();
    expect(controller.phase.value).toBe('error');
    expect(controller.errorStage.value).toBe('check');

    await controller.retry();
    expect(check).toHaveBeenCalledTimes(2);
    expect(download).toHaveBeenCalledOnce();
    expect(mocks.track).toHaveBeenCalledWith('forced_upgrade_action', expect.objectContaining({
      action: 'retry',
      trigger: 'error',
      error_stage: 'check',
      attempt: 2,
    }));
    controller.dispose();
  });

  it('downloads and restarts through the existing updater bridge', async () => {
    const { controller, status, install } = setup();
    await controller.start();
    await controller.upgrade();
    status.value = { state: 'downloaded', version: '1.2.0' };
    await nextTick();
    expect(controller.phase.value).toBe('downloaded');
    await controller.restart();
    expect(install).toHaveBeenCalledOnce();
    expect(mocks.track).toHaveBeenCalledWith('forced_upgrade_action', expect.objectContaining({
      action: 'restart',
    }));
    controller.dispose();
  });
});
