export const LOCALES = ['en', 'zh'] as const;
export type Locale = (typeof LOCALES)[number];
export type LocalizedText = Readonly<Record<Locale, string>>;
export const DEFAULT_LOCALE: Locale = 'en';

let current: Locale = DEFAULT_LOCALE;

export function setLocale(locale: Locale): void {
  current = locale;
}

export function t(text: LocalizedText): string {
  return text[current];
}

export function searchWords(text: LocalizedText): string {
  return current === 'en' ? text.en : `${text.en} ${t(text)}`;
}
