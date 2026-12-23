import { resetObservationScopes } from './observationScope';

import type { Translator } from '../../core/contracts';

export interface KimiClientDeps {
  t: Translator;
  locale?: () => string;
  sessionUrlRouting?: boolean;
}

const defaultDeps: KimiClientDeps = {
  t: (key) => key,
  locale: () => 'en',
};

let currentDeps: KimiClientDeps = defaultDeps;

export function setKimiClientDeps(deps: KimiClientDeps): void {
  resetObservationScopes();
  currentDeps = deps;
}

export function resetKimiClientDeps(): void {
  resetObservationScopes();
  currentDeps = defaultDeps;
}

export function sessionUrlRoutingEnabled(): boolean {
  return currentDeps.sessionUrlRouting ?? true;
}

export function t(key: string, params?: Record<string, unknown>): string {
  return currentDeps.t(key, params);
}

export function clientLocale(): string {
  return currentDeps.locale?.() ?? 'en';
}
