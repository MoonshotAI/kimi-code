import { createI18n, type I18n } from 'vue-i18n';
import { detectLocaleWeb } from '@moonshot-ai/i18n-shared/detect';
import type { Locale, TranslationKey } from '@moonshot-ai/i18n-shared/types';
import { LOCALE_STORAGE_KEY } from './constants';
import en from './locales/en';
import zh from './locales/zh';

export const messages = { en, zh };

export type KimiI18nMessageKey = TranslationKey<typeof en>;

export function detect(): Locale {
  return detectLocaleWeb(LOCALE_STORAGE_KEY);
}

export type KimiI18n = I18n<typeof messages, {}, {}, string, false>;

export function createKimiI18n(opts: { locale?: Locale } = {}): KimiI18n {
  const locale = opts.locale ?? detect();
  return createI18n({
    legacy: false,
    locale,
    fallbackLocale: 'en',
    messages,
    // Usage strings carry angle-bracket tokens such as <path>; keep them as text.
    warnHtmlMessage: false,
  });
}
