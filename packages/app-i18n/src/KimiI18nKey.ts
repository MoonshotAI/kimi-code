import { getCurrentInstance, inject, type InjectionKey } from 'vue';
import { useI18n, type NamedValue } from 'vue-i18n';
import type { KimiI18nMessageKey } from './createKimiI18n';

export interface KimiI18nApi {
  readonly t: (key: KimiI18nMessageKey | (string & {}), params?: NamedValue) => string;
}

export const KimiI18nKey: InjectionKey<KimiI18nApi> = Symbol('KimiI18n');

const identity: KimiI18nApi = { t: (key) => key };

export function useKimiI18n(): KimiI18nApi {
  if (!getCurrentInstance()) return identity;

  const provided = inject(KimiI18nKey, null);
  if (provided) return provided;

  try {
    const composer = useI18n();
    return {
      t: (key, params) => composer.t(key, params as NamedValue),
    };
  } catch {
    // UI packages also render in isolation (tests, Storybook) without an app-level i18n.
    return identity;
  }
}
