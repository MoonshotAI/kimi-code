import { resetObservationScopes } from './observationScope';

import type { Translator } from '@moonshot-ai/app-core/contracts';

export interface KimiClientDeps {
  t: Translator;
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

export function t(key: string, params?: Record<string, unknown>): string {
  return currentDeps.t(key, params);
}
