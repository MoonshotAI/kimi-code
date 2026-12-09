import { resetObservationScopes } from './observationScope';

import type { Translator } from '@moonshot-ai/app-core/contracts';

export interface KimiClientDeps {
  t: Translator;
  routeBase?: () => URL;
}

const defaultDeps: KimiClientDeps = {
  t: (key) => key,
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

export function routeBase(): URL | undefined {
  return currentDeps.routeBase?.();
}

export function t(key: string, params?: Record<string, unknown>): string {
  return currentDeps.t(key, params);
}
