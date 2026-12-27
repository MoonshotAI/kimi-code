import type { ResourceConfigDefinition } from '../common/definition';
import {
  nonEmptyString,
  parseResourceConfigDisplay,
  parseResourceConfigSystems,
  parseResourceConfigTime,
  parseResourceConfigTtlHours,
  trimmedText,
  type ResourceConfigDisplay,
} from '../common/rules';

export interface ClientBanner {
  key: string;
  tag: string | null;
  mainText: string | null;
  subText: string | null;
  display: ResourceConfigDisplay;
  ttlHours?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function meetsCliPlatform(value: unknown): boolean {
  if (typeof value !== 'string') return true;
  const platform = value.trim().toLowerCase();
  return platform === '' || platform === 'all' || platform === 'cli';
}

export const clientBannerDefinition: ResourceConfigDefinition<ClientBanner> = {
  name: 'client_banner',
  client: 'cli',
  select: 'random',
  items(config) {
    const tips: unknown = isRecord(config) ? config['banner_tips'] : undefined;
    return Array.isArray(tips) ? (tips as unknown[]) : [];
  },
  parse(raw) {
    if (!isRecord(raw) || raw['banner_enabled'] !== true) return null;
    const key = trimmedText(raw['banner_id']);
    if (key === null || !meetsCliPlatform(raw['banner_platform'])) return null;
    const tag = trimmedText(raw['banner_title']);
    const mainText = trimmedText(raw['banner_maintext']);
    if (tag === null && mainText === null) return null;
    const display = parseResourceConfigDisplay(raw['banner_display']);
    const ttlHours = display === 'cooldown' ? parseResourceConfigTtlHours(raw['banner_display_ttl_hours']) : undefined;
    return {
      id: key,
      rules: {
        minVersion: nonEmptyString(raw['banner_min_version']),
        maxVersion: nonEmptyString(raw['banner_max_version']),
        exactVersion: nonEmptyString(raw['banner_version']),
        systems: parseResourceConfigSystems(raw['banner_system']),
        startTime: parseResourceConfigTime(raw['banner_start_time']),
        endTime: parseResourceConfigTime(raw['banner_end_time']),
        audience: raw['kfc_audience'],
        display,
        ttlHours,
      },
      content: { key, tag, mainText, subText: trimmedText(raw['banner_subtext']), display, ttlHours },
    };
  },
};
