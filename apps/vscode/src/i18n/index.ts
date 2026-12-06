import type { Locale, TranslationKey as SharedTranslationKey } from '@moonshot-ai/i18n-shared';
import { detectLocaleNode, translate } from '@moonshot-ai/i18n-shared';

import en from './locales/en';
import zh from './locales/zh';

export type { Locale };
export type TranslationKey = SharedTranslationKey<typeof en>;

const messages = { en, zh } as const;

let locale: Locale = detectLocaleNode();

export function getLocale(): Locale {
  return locale;
}

export function setLocale(next: Locale): void {
  locale = next;
}

export function setLocaleFromVsCodeLanguage(language: string | undefined): void {
  setLocale(language?.toLowerCase().startsWith('zh') ? 'zh' : 'en');
}

export function t(key: TranslationKey, params?: Record<string, string | number>): string {
  return translate(messages[locale], messages.en, key, params);
}
