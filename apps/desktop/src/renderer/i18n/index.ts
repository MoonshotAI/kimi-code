import { createKimiI18n, detect } from '@moonshot-ai/app-i18n';
import { safeSetString, STORAGE_KEYS } from '@moonshot-ai/app-core/lib';

export const availableLocales = [
  { code: 'en', label: 'English' },
  { code: 'zh', label: '简体中文' },
] as const;

export type LocaleCode = (typeof availableLocales)[number]['code'];

export const i18n = createKimiI18n({ locale: detect() });

function syncDocumentLang(locale: string): void {
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
}

syncDocumentLang(i18n.global.locale.value);

export function setLocale(l: LocaleCode): void {
  i18n.global.locale.value = l;
  safeSetString(STORAGE_KEYS.locale, l);
  syncDocumentLang(l);
}

export default i18n;
