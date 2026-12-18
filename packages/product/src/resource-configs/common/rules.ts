import { eq, gte, lt, valid } from 'semver';

import { meetsResourceConfigAudience, type ResourceConfigAudience } from './audience';

export type ResourceConfigDisplay = 'always' | 'once' | 'cooldown';

export interface ResourceConfigRules {
  minVersion?: string;
  maxVersion?: string;
  exactVersion?: string;
  systems?: readonly string[];
  startTime?: Date;
  endTime?: Date;
  audience?: unknown;
  display: ResourceConfigDisplay;
  ttlHours?: number;
}

export interface ResourceConfigContext {
  clientVersion: string;
  system: string;
  audience: ResourceConfigAudience;
  now: Date;
}

export interface ResourceConfigShownState {
  version: 1;
  shown: Record<string, { lastShownAt: string }>;
}

export const DEFAULT_RESOURCE_CONFIG_TTL_HOURS = 24;

const HOUR_MS = 60 * 60 * 1000;

export function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function trimmedText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parseResourceConfigSystems(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const systems = value
    .map((entry) => (typeof entry === 'string' ? entry.trim().toLowerCase() : ''))
    .filter((entry) => entry.length > 0);
  return systems.length > 0 ? systems : undefined;
}

function normalizeUtcDate(value: string): string {
  if (value.endsWith('Z')) return value;
  if (/[+-]\d{2}:\d{2}$/.test(value)) return value;
  return `${value}Z`;
}

export function parseResourceConfigTime(value: unknown): Date | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined;
  const date = new Date(normalizeUtcDate(value));
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function parseResourceConfigDisplay(value: unknown): ResourceConfigDisplay {
  if (value === 'once') return 'once';
  if (value === 'cooldown') return 'cooldown';
  return 'always';
}

export function parseResourceConfigTtlHours(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : DEFAULT_RESOURCE_CONFIG_TTL_HOURS;
}

function meetsVersionConstraint(
  constraint: string | undefined,
  clientVersion: string,
  compare: (current: string, target: string) => boolean,
): boolean {
  if (constraint === undefined) return true;
  const target = valid(constraint);
  const current = valid(clientVersion);
  if (target === null || current === null) return false;
  return compare(current, target);
}

function meetsSystem(systems: readonly string[] | undefined, system: string): boolean {
  return systems === undefined || systems.includes(system);
}

function isWithinWindow(start: Date | undefined, end: Date | undefined, now: Date): boolean {
  if (start !== undefined && now < start) return false;
  if (end !== undefined && now > end) return false;
  return true;
}

export function meetsResourceConfigRules(rules: ResourceConfigRules, context: ResourceConfigContext): boolean {
  return (
    meetsVersionConstraint(rules.minVersion, context.clientVersion, gte) &&
    meetsVersionConstraint(rules.maxVersion, context.clientVersion, lt) &&
    meetsVersionConstraint(rules.exactVersion, context.clientVersion, eq) &&
    meetsSystem(rules.systems, context.system) &&
    isWithinWindow(rules.startTime, rules.endTime, context.now) &&
    meetsResourceConfigAudience(rules.audience, context.audience)
  );
}

export function shouldDisplayResourceConfigItem(
  id: string,
  rules: Pick<ResourceConfigRules, 'display' | 'ttlHours'>,
  state: ResourceConfigShownState,
  now: Date,
): boolean {
  if (rules.display === 'always') return true;
  const raw = state.shown[id]?.lastShownAt;
  const lastShownAt = raw === undefined ? Number.NaN : Date.parse(raw);
  if (Number.isNaN(lastShownAt)) return true;
  if (rules.display === 'once') return false;
  const ttlHours = parseResourceConfigTtlHours(rules.ttlHours);
  return now.getTime() - lastShownAt >= ttlHours * HOUR_MS;
}
