import { z } from 'zod';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Event } from '#/_base/event';

import type { CloudBrowserPolicy } from './browserPolicy';

export const BUSINESS_BROWSER_SETTINGS_CONFIG_NAME = 'business_browser_settings';
export const DEFAULT_CLOUD_BROWSER_REFRESH_INTERVAL_HOURS = 24;
export const MAX_CLOUD_BROWSER_REFRESH_INTERVAL_HOURS = 24 * 30;

export interface CloudBrowserSettings {
  readonly policy: CloudBrowserPolicy | undefined;
  readonly refreshIntervalHours: number;
}

export const cloudBrowserSettingsConfigSchema = z
  .object({
    builtin_browser_enabled: z.boolean(),
    refresh_interval_hours: z
      .number()
      .positive()
      .max(MAX_CLOUD_BROWSER_REFRESH_INTERVAL_HOURS)
      .optional()
      .catch(undefined),
  })
  .transform(({ builtin_browser_enabled, refresh_interval_hours }): CloudBrowserSettings => ({
    policy: builtin_browser_enabled ? undefined : { mode: 'disabled' },
    refreshIntervalHours: refresh_interval_hours ?? DEFAULT_CLOUD_BROWSER_REFRESH_INTERVAL_HOURS,
  }));

export interface ICloudBrowserPolicyService {
  readonly _serviceBrand: undefined;
  readonly ready: Promise<void>;
  readonly onDidChange: Event<void>;

  browserPolicy(): CloudBrowserPolicy | undefined;
}

export const ICloudBrowserPolicyService: ServiceIdentifier<ICloudBrowserPolicyService> =
  createDecorator<ICloudBrowserPolicyService>('cloudBrowserPolicyService');
