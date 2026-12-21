import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  createCloudAppenderMock,
  logMock,
  systemMetricsMock,
  nativeThemeMock,
  resolveKimiHomeMock,
  shouldReportFirstLaunchMock,
  markFirstLaunchReportedMock,
} = vi.hoisted(() => ({
  createCloudAppenderMock: vi.fn(),
  logMock: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  systemMetricsMock: { start: vi.fn(), stop: vi.fn() },
  nativeThemeMock: { shouldUseDarkColors: false },
  resolveKimiHomeMock: vi.fn((): string => '/tmp/kimi-telemetry-test'),
  shouldReportFirstLaunchMock: vi.fn((): boolean => false),
  markFirstLaunchReportedMock: vi.fn(),
}));

vi.mock('electron', () => ({ nativeTheme: nativeThemeMock }));
vi.mock('@moonshot-ai/agent-core-v2/app/bootstrap/bootstrap', () => ({ resolveKimiHome: resolveKimiHomeMock }));
vi.mock('@moonshot-ai/agent-core-v2', () => ({
  createCloudAppender: createCloudAppenderMock,
  IConfigService: 'IConfigService',
  IOAuthService: 'IOAuthService',
  IOAuthToolkit: 'IOAuthToolkit',
  ITelemetryService: 'ITelemetryService',
}));
vi.mock('../../../src/main/diagnostics/log', () => ({ log: logMock, launchId: () => 'launch-1', launchChannel: () => 'stable' }));
vi.mock('../../../src/main/diagnostics/system-metrics', () => ({
  startDesktopSystemMetrics: systemMetricsMock.start,
  stopDesktopSystemMetrics: systemMetricsMock.stop,
}));
vi.mock('../../../src/main/app/ui-state', () => ({
  shouldReportFirstLaunch: shouldReportFirstLaunchMock,
  markFirstLaunchReported: markFirstLaunchReportedMock,
}));

import {
  daysSince,
  resetDaysSinceInstallCacheForTests,
  wireDesktopTelemetry,
  type DesktopTelemetryEngine,
} from '../../../src/main/diagnostics/telemetry';
import { isTelemetryConsentEnabled, wireEngineTelemetry } from '../../../src/engine/telemetry';
import {
  setDesktopTrackImpl,
  setRuntimeLocale,
  trackDesktopEvent,
} from '../../../src/main/diagnostics/track';

const EXISTING_DEVICE = { deviceId: 'device-1' } as const;

function engineOf(core: unknown): DesktopTelemetryEngine {
  return {
    wireTelemetry: (options) => wireEngineTelemetry(core as never, logMock, options),
    sessionCount: () => Promise.resolve(0),
  };
}

function makeCore(configValue: unknown, opts: { getThrows?: boolean } = {}) {
  const configService = {
    ready: Promise.resolve(),
    get: vi.fn(() => {
      if (opts.getThrows === true) throw new Error('unknown key');
      return configValue;
    }),
  };
  const telemetryService = {
    addAppender: vi.fn(),
    track: vi.fn(),
    track2: vi.fn(),
    shutdown: vi.fn().mockResolvedValue(undefined),
  };
  const auth = { getCachedAccessToken: vi.fn().mockResolvedValue('tok-1') };
  const oauth = { getTelemetryIdentity: vi.fn().mockResolvedValue(null) };
  const services: Record<string, unknown> = {
    IConfigService: configService,
    ITelemetryService: telemetryService,
    IOAuthToolkit: auth,
    IOAuthService: oauth,
  };
  const accessor = { get: vi.fn((token: string) => services[token]) };
  return { core: { accessor }, configService, telemetryService, auth, oauth };
}

function makeAppender() {
  return {
    track: vi.fn(),
    refreshIdentity: vi.fn().mockResolvedValue(undefined),
    startPeriodicFlush: vi.fn(),
    stopPeriodicFlush: vi.fn(),
    retryDiskEvents: vi.fn().mockResolvedValue(undefined),
  };
}

describe('isTelemetryConsentEnabled', () => {
  it('defaults to enabled (opt-out): undefined / non-false config values stay on', () => {
    for (const value of [undefined, null, true, 0, 'false']) {
      expect(isTelemetryConsentEnabled(value, undefined)).toBe(true);
    }
  });

  it('is disabled only by an explicit config false', () => {
    expect(isTelemetryConsentEnabled(false, undefined)).toBe(false);
  });

  it('is disabled by the KIMI_DISABLE_TELEMETRY truthy set, case/whitespace-insensitive', () => {
    for (const env of ['1', 'true', 't', 'yes', 'y', ' TRUE ', 'Yes']) {
      expect(isTelemetryConsentEnabled(undefined, env)).toBe(false);
    }
  });

  it('ignores non-truthy env values', () => {
    for (const env of ['', '0', 'false', 'no', '2']) {
      expect(isTelemetryConsentEnabled(undefined, env)).toBe(true);
    }
  });

  it('env disables even when config enables', () => {
    expect(isTelemetryConsentEnabled(true, '1')).toBe(false);
  });
});

describe('wireDesktopTelemetry', () => {
  beforeEach(() => {
    vi.stubEnv('KIMI_DISABLE_TELEMETRY', undefined);
    createCloudAppenderMock.mockReset();
    logMock.info.mockClear();
    logMock.error.mockClear();
    systemMetricsMock.start.mockClear();
    systemMetricsMock.stop.mockClear();
    shouldReportFirstLaunchMock.mockReset().mockReturnValue(false);
    markFirstLaunchReportedMock.mockClear();
  });

  it('returns null without touching the telemetry service when config opts out', async () => {
    const { core, telemetryService } = makeCore(false);
    const handle = await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);
    expect(handle).toBeNull();
    expect(telemetryService.addAppender).not.toHaveBeenCalled();
    expect(createCloudAppenderMock).not.toHaveBeenCalled();
    expect(systemMetricsMock.start).not.toHaveBeenCalled();
  });

  it('returns null when KIMI_DISABLE_TELEMETRY is truthy', async () => {
    vi.stubEnv('KIMI_DISABLE_TELEMETRY', 'yes');
    const { core, telemetryService } = makeCore(undefined);
    const handle = await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);
    expect(handle).toBeNull();
    expect(telemetryService.addAppender).not.toHaveBeenCalled();
  });

  it('wires the cloud appender with desktop identity and starts periodic flush + disk retry', async () => {
    const appender = makeAppender();
    createCloudAppenderMock.mockReturnValue(appender);
    const { core, telemetryService, auth, oauth } = makeCore(undefined);
    oauth.getTelemetryIdentity.mockResolvedValue({ businessId: 'biz_1' });

    const handle = await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);

    expect(handle).not.toBeNull();
    expect(createCloudAppenderMock).toHaveBeenCalledOnce();
    const [accessor, host] = createCloudAppenderMock.mock.calls[0]!;
    expect(accessor).toBe(core.accessor);
    expect(host.deviceId).toBe('device-1');
    expect(host.appName).toBe('kimi-code-desktop');
    expect(host.uiMode).toBe('desktop');
    await expect(host.getAccessToken()).resolves.toBe('tok-1');
    expect(auth.getCachedAccessToken).toHaveBeenCalledOnce();
    await expect(host.getIdentity()).resolves.toEqual({ businessId: 'biz_1' });
    expect(appender.refreshIdentity).toHaveBeenCalledOnce();

    expect(telemetryService.addAppender).toHaveBeenCalledWith(appender);
    expect(appender.startPeriodicFlush).toHaveBeenCalledOnce();
    expect(appender.retryDiskEvents).toHaveBeenCalledOnce();
    expect(systemMetricsMock.start).toHaveBeenCalledWith({ sessionCount: expect.any(Function) });
    expect(telemetryService.track2).not.toHaveBeenCalledWith('first_launch');
  });

  it('maps an undefined cached token to null for the transport', async () => {
    const appender = makeAppender();
    createCloudAppenderMock.mockReturnValue(appender);
    const { core, auth } = makeCore(undefined);
    auth.getCachedAccessToken.mockResolvedValue(undefined);

    await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);
    const host = createCloudAppenderMock.mock.calls[0]![1];
    await expect(host.getAccessToken()).resolves.toBeNull();
  });

  it('tracks first_launch only after the appender is installed, then marks it reported', async () => {
    const appender = makeAppender();
    createCloudAppenderMock.mockReturnValue(appender);
    const { core, telemetryService } = makeCore(undefined);
    shouldReportFirstLaunchMock.mockReturnValue(true);

    await wireDesktopTelemetry(engineOf(core), { deviceId: 'device-new' });

    expect(telemetryService.track2).toHaveBeenCalledWith('first_launch');
    expect(telemetryService.addAppender.mock.invocationCallOrder[0]).toBeLessThan(
      telemetryService.track2.mock.invocationCallOrder[0]!,
    );
    expect(markFirstLaunchReportedMock).toHaveBeenCalledOnce();
    expect(telemetryService.track2.mock.invocationCallOrder[0]).toBeLessThan(
      markFirstLaunchReportedMock.mock.invocationCallOrder[0]!,
    );
  });

  it('still wires when the config read throws (defaults to enabled)', async () => {
    const appender = makeAppender();
    createCloudAppenderMock.mockReturnValue(appender);
    const { core, telemetryService } = makeCore(undefined, { getThrows: true });

    const handle = await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);
    expect(handle).not.toBeNull();
    expect(telemetryService.addAppender).toHaveBeenCalledWith(appender);
  });

  it('returns null and logs instead of throwing when wiring fails', async () => {
    const core = {
      accessor: {
        get: vi.fn(() => {
          throw new Error('no such service');
        }),
      },
    };
    const handle = await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);
    expect(handle).toBeNull();
    expect(logMock.error).toHaveBeenCalledOnce();
  });

  it('shutdown emits exit, stops periodic flush, flushes, and is idempotent', async () => {
    const appender = makeAppender();
    createCloudAppenderMock.mockReturnValue(appender);
    const { core, telemetryService } = makeCore(undefined);

    const handle = await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);
    expect(handle).not.toBeNull();
    await Promise.all([handle!.shutdown(), handle!.shutdown()]);

    expect(systemMetricsMock.stop).toHaveBeenCalledOnce();
    expect(telemetryService.track2).toHaveBeenCalledOnce();
    expect(telemetryService.track2).toHaveBeenCalledWith('exit', {
      duration_ms: expect.any(Number),
    });
    expect(appender.stopPeriodicFlush).toHaveBeenCalledOnce();
    expect(telemetryService.shutdown).toHaveBeenCalledOnce();
  });

  it('shutdown resolves within 3s even when the telemetry service never settles', async () => {
    vi.useFakeTimers();
    try {
      const appender = makeAppender();
      createCloudAppenderMock.mockReturnValue(appender);
      const { core, telemetryService } = makeCore(undefined);
      telemetryService.shutdown.mockReturnValue(new Promise<void>(() => {}));

      const handle = await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);
      expect(handle).not.toBeNull();
      let settled = false;
      const shutdownPromise = handle!.shutdown().then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(3_000);
      await shutdownPromise;

      expect(settled).toBe(true);
      expect(appender.stopPeriodicFlush).toHaveBeenCalledOnce();
      setDesktopTrackImpl(null);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('daysSince', () => {
  it('floors whole days and clamps negative values to zero', () => {
    const day = 86_400_000;
    const now = 100 * day;
    expect(daysSince(now, now)).toBe(0);
    expect(daysSince(now - 0.9 * day, now)).toBe(0);
    expect(daysSince(now - 1.5 * day, now)).toBe(1);
    expect(daysSince(now - 42 * day, now)).toBe(42);
    expect(daysSince(now + day, now)).toBe(0);
  });
});

describe('super properties injection', () => {
  let homeDir: string;

  beforeEach(async () => {
    vi.stubEnv('KIMI_DISABLE_TELEMETRY', undefined);
    createCloudAppenderMock.mockReset();
    nativeThemeMock.shouldUseDarkColors = false;
    setRuntimeLocale(undefined);
    resetDaysSinceInstallCacheForTests();
    homeDir = await mkdtemp(join(tmpdir(), 'kimi-telemetry-'));
    resolveKimiHomeMock.mockReturnValue(homeDir);
  });

  afterEach(() => {
    setDesktopTrackImpl(null);
    setRuntimeLocale(undefined);
  });

  function wiredTrack(): ReturnType<typeof makeAppender> {
    const appender = makeAppender();
    createCloudAppenderMock.mockReturnValue(appender);
    return appender;
  }

  it('merges runtime context into every event; event-own fields win', async () => {
    await writeFile(join(homeDir, 'device_id'), 'device-1');
    const appender = wiredTrack();
    const { core } = makeCore(undefined);
    setRuntimeLocale('zh');

    const handle = await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);
    expect(handle).not.toBeNull();

    trackDesktopEvent('window_lifecycle', { action: 'shown' });
    expect(appender.track).toHaveBeenCalledWith({
      event: 'window_lifecycle',
      context: {},
      properties: {
        action: 'shown',
        locale: 'zh',
        theme: 'light',
        days_since_install: 0,
        app_uptime_ms: expect.any(Number),
        launch_id: 'launch-1',
        release_channel: 'stable',
      },
    });

    trackDesktopEvent('app_crashed', { process: 'main', kind: 'uncaught_exception', app_uptime_ms: 42 });
    expect(appender.track).toHaveBeenCalledWith({
      event: 'app_crashed',
      context: {},
      properties: expect.objectContaining({ app_uptime_ms: 42 }),
    });

    trackDesktopEvent('native_ipc_used', { channel: 'dialog-open' });
    expect(appender.track).toHaveBeenCalledWith({
      event: 'native_ipc_used',
      context: {},
      properties: expect.objectContaining({ channel: 'dialog-open', release_channel: 'stable' }),
    });

    await handle!.shutdown();
  });

  it('lifts session_id from properties into context', async () => {
    const appender = wiredTrack();
    const { core } = makeCore(undefined);

    const handle = await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);
    expect(handle).not.toBeNull();

    trackDesktopEvent('session_busy_longtasks', {
      session_id: 'session-1',
      longtask_count: 1,
      longtask_total_ms: 80,
      longtask_max_ms: 80,
      busy_duration_ms: 100,
    });
    expect(appender.track).toHaveBeenCalledWith({
      event: 'session_busy_longtasks',
      context: { session_id: 'session-1' },
      properties: {
        longtask_count: 1,
        longtask_total_ms: 80,
        longtask_max_ms: 80,
        busy_duration_ms: 100,
        theme: 'light',
        app_uptime_ms: expect.any(Number),
        launch_id: 'launch-1',
        release_channel: 'stable',
      },
    });

    await handle!.shutdown();
  });

  it('omits context values that are unset or unreadable', async () => {
    const appender = wiredTrack();
    const { core } = makeCore(undefined);

    const handle = await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);
    expect(handle).not.toBeNull();

    trackDesktopEvent('global_shortcut_invoked', { action: 'summonApp' });
    const call = appender.track.mock.calls.at(-1)?.[0] as { properties: Record<string, unknown> };
    const properties = call.properties;
    expect(properties['locale']).toBeUndefined();
    expect(properties['days_since_install']).toBeUndefined();
    expect(properties['app_uptime_ms']).toEqual(expect.any(Number));
    expect(properties['theme']).toBe('light');

    await handle!.shutdown();
  });

  it('reflects later context updates and the dark theme', async () => {
    const appender = wiredTrack();
    const { core } = makeCore(undefined);
    nativeThemeMock.shouldUseDarkColors = true;

    const handle = await wireDesktopTelemetry(engineOf(core), EXISTING_DEVICE);
    setRuntimeLocale('en');

    trackDesktopEvent('global_shortcut_invoked', { action: 'summonApp' });
    expect(appender.track).toHaveBeenCalledWith({
      event: 'global_shortcut_invoked',
      context: {},
      properties: expect.objectContaining({ locale: 'en', theme: 'dark' }),
    });

    await handle!.shutdown();
  });
});
