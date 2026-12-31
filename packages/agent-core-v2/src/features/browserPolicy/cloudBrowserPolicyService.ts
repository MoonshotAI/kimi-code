import type { Fiber, ServiceFunctionRecipe } from '#/_base/di/fiber';
import {
  CLIENT_CONFIG_MIN_REFRESH_INTERVAL_MS,
  IKimiCodeClientConfigService,
} from '#/features/systemPrompt/clientConfig/kimiCodeClientConfig';

import {
  BUSINESS_BROWSER_SETTINGS_CONFIG_NAME,
  cloudBrowserSettingsConfigSchema,
  DEFAULT_CLOUD_BROWSER_REFRESH_INTERVAL_HOURS,
  ICloudBrowserPolicyService,
} from './cloudBrowserPolicy';

const HOUR_MS = 3_600_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export const cloudBrowserPolicyService = Object.assign(
  (fiber: Fiber): ICloudBrowserPolicyService => {
    const clientConfigs = fiber.get(IKimiCodeClientConfigService);
    const settings = clientConfigs.track({
      name: BUSINESS_BROWSER_SETTINGS_CONFIG_NAME,
      schema: cloudBrowserSettingsConfigSchema,
      workspace: 'business',
      minRefreshIntervalMs: CLIENT_CONFIG_MIN_REFRESH_INTERVAL_MS,
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastRefreshStartedAt = 0;
    let intervalMs = DEFAULT_CLOUD_BROWSER_REFRESH_INTERVAL_HOURS * HOUR_MS;

    function scheduleNext(): void {
      if (timer !== undefined) clearTimeout(timer);
      const delay = Math.max(
        0,
        Math.min(lastRefreshStartedAt + intervalMs - Date.now(), MAX_TIMER_DELAY_MS),
      );
      timer = setTimeout(() => {
        lastRefreshStartedAt = Date.now();
        settings.refreshInBackground();
        scheduleNext();
      }, delay);
      timer.unref?.();
    }

    const subscription = settings.onDidChange(() => {
      const snapshot = settings.peek();
      if (snapshot !== undefined) {
        lastRefreshStartedAt = Date.now();
        intervalMs = snapshot.config.refreshIntervalHours * HOUR_MS;
      }
      scheduleNext();
    });

    const ready = settings.ready.finally(() => {
      lastRefreshStartedAt = Date.now();
      const snapshot = settings.peek();
      if (snapshot !== undefined) {
        intervalMs = snapshot.config.refreshIntervalHours * HOUR_MS;
      }
      scheduleNext();
    });

    fiber.effect(() => () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      subscription.dispose();
      settings.dispose();
    });

    return {
      _serviceBrand: undefined,
      ready,
      onDidChange: settings.onDidChange,
      browserPolicy: () => settings.peek()?.config.policy,
    };
  },
  {
    inject: [IKimiCodeClientConfigService],
  },
) as ServiceFunctionRecipe;
