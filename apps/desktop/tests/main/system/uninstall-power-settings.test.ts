import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  lock: vi.fn(),
  ready: vi.fn(),
  exit: vi.fn(),
  restore: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}));
vi.mock('electron', () => ({ app: { requestSingleInstanceLock: mocks.lock, whenReady: mocks.ready, exit: mocks.exit } }));
vi.mock('../../../src/main/system/prevent-lid-sleep', () => ({ setLidSleepPreventionEnabled: mocks.restore }));
vi.mock('../../../src/main/diagnostics/log', () => ({ log: { info: mocks.logInfo, warn: mocks.logWarn, error: vi.fn() } }));
import { restorePowerSettingsForUninstall, UNINSTALL_RESTORE_EXIT_CODES } from '../../../src/main/system/uninstall-power-settings';

const platform = process.platform;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.lock.mockReturnValue(true);
  mocks.ready.mockResolvedValue(undefined);
  mocks.restore.mockResolvedValue(undefined);
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
});
afterEach(() => { Object.defineProperty(process, 'platform', { value: platform, configurable: true }); });

it('returns success only after power settings have been restored', async () => {
  let finish!: () => void;
  mocks.restore.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
  const pending = restorePowerSettingsForUninstall();
  await Promise.resolve();
  expect(mocks.restore).toHaveBeenCalledWith(false);
  expect(mocks.exit).not.toHaveBeenCalled();
  finish();
  await pending;
  expect(mocks.exit).toHaveBeenCalledExactlyOnceWith(0);
});

it('reports the failure reason when restoration fails or elevation is cancelled', async () => {
  mocks.restore.mockRejectedValue(new Error('cancelled'));
  await restorePowerSettingsForUninstall();
  expect(mocks.logWarn).toHaveBeenCalledWith(expect.stringContaining('cancelled'));
  expect(mocks.exit).toHaveBeenCalledExactlyOnceWith(UNINSTALL_RESTORE_EXIT_CODES.failed);
});

it('distinguishes a running instance from a failed power-settings restore', async () => {
  mocks.lock.mockReturnValue(false);
  await restorePowerSettingsForUninstall();
  expect(mocks.restore).not.toHaveBeenCalled();
  expect(mocks.logWarn).toHaveBeenCalledWith(expect.stringContaining('single-instance lock'));
  expect(mocks.exit).toHaveBeenCalledExactlyOnceWith(UNINSTALL_RESTORE_EXIT_CODES.instanceRunning);
});
