import { Disposable } from '#/_base/di/lifecycle';
import type { Event } from '#/_base/event';
import {
  IKimiCodeClientConfigService,
  type KimiCodeClientConfig,
} from '#/app/kimiCodeClientConfig/kimiCodeClientConfig';

import type { CloudBrowserPolicy } from './browserPolicy';
import {
  BUSINESS_BROWSER_SETTINGS_CONFIG_NAME,
  type CloudBrowserSettings,
  cloudBrowserSettingsConfigSchema,
  DEFAULT_CLOUD_BROWSER_REFRESH_INTERVAL_HOURS,
  ICloudBrowserPolicyService,
} from './cloudBrowserPolicy';

const HOUR_MS = 3_600_000;
const IDENTITY_REFRESH_GUARD_MS = 60_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export class CloudBrowserPolicyService extends Disposable implements ICloudBrowserPolicyService {
  declare readonly _serviceBrand: undefined;

  readonly ready: Promise<void>;
  readonly onDidChange: Event<void>;
  private readonly settings: KimiCodeClientConfig<CloudBrowserSettings>;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastRefreshStartedAt = 0;
  private intervalMs = DEFAULT_CLOUD_BROWSER_REFRESH_INTERVAL_HOURS * HOUR_MS;

  constructor(@IKimiCodeClientConfigService clientConfigs: IKimiCodeClientConfigService) {
    super();
    this.settings = this._register(
      clientConfigs.track({
        name: BUSINESS_BROWSER_SETTINGS_CONFIG_NAME,
        schema: cloudBrowserSettingsConfigSchema,
        workspace: 'business',
        minRefreshIntervalMs: IDENTITY_REFRESH_GUARD_MS,
      }),
    );
    this.onDidChange = this.settings.onDidChange;
    this._register(
      this.settings.onDidChange(() => {
        const snapshot = this.settings.peek();
        if (snapshot !== undefined) {
          this.lastRefreshStartedAt = Date.now();
          this.intervalMs = snapshot.config.refreshIntervalHours * HOUR_MS;
        }
        this.scheduleNext();
      }),
    );
    this.ready = this.settings.ready.finally(() => {
      this.lastRefreshStartedAt = Date.now();
      const snapshot = this.settings.peek();
      if (snapshot !== undefined) {
        this.intervalMs = snapshot.config.refreshIntervalHours * HOUR_MS;
      }
      this.scheduleNext();
    });
    this._register({
      dispose: () => {
        if (this.timer !== undefined) clearTimeout(this.timer);
        this.timer = undefined;
      },
    });
  }

  browserPolicy(): CloudBrowserPolicy | undefined {
    return this.settings.peek()?.config.policy;
  }

  private scheduleNext(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    const delay = Math.max(
      0,
      Math.min(this.lastRefreshStartedAt + this.intervalMs - Date.now(), MAX_TIMER_DELAY_MS),
    );
    this.timer = setTimeout(() => {
      this.lastRefreshStartedAt = Date.now();
      this.settings.refreshInBackground();
      this.scheduleNext();
    }, delay);
    this.timer.unref?.();
  }
}
