
import { ref, watch } from 'vue';
import { safeGetString, safeRemove, safeSetString } from '../lib/safeStorage';

export type ColorScheme = 'light' | 'dark' | 'system';

export type FontScale = 'small' | 'medium' | 'large' | 'xlarge';

const COLOR_SCHEME_VALUES: readonly string[] = ['light', 'dark', 'system'];
const FONT_SCALE_VALUES: readonly string[] = ['small', 'medium', 'large', 'xlarge'];
const FONT_SCALE_DEFAULT: FontScale = 'medium';

const KEY_COLOR_SCHEME = 'kimi-web.color-scheme';
const KEY_FONT_SCALE = 'kimi-web.font-scale';
const LEGACY_KEY_UI_FONT_SIZE = 'kimi-web.ui-font-size';

function loadColorScheme(): ColorScheme {
  const v = safeGetString(KEY_COLOR_SCHEME);
  if (v && COLOR_SCHEME_VALUES.includes(v)) return v as ColorScheme;
  return 'system';
}

const SCHEME_BG = { light: '#ffffff', dark: '#121212' } as const;
const SYSTEM_DARK_QUERY = '(prefers-color-scheme: dark)';

function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(SYSTEM_DARK_QUERY).matches;
}

function effectiveTheme(c: string | undefined): 'light' | 'dark' | undefined {
  if (c === 'light' || c === 'dark') return c;
  if (c === 'system') return systemPrefersDark() ? 'dark' : 'light';
  return undefined;
}

let themeSwitchRun = 0;

function nextFrame(callback: () => void): void {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(callback);
  else setTimeout(callback, 16);
}

function suspendTransitions(): void {
  const root = document.documentElement;
  const run = ++themeSwitchRun;
  root.dataset['themeSwitching'] = '';
  void root.getBoundingClientRect();
  nextFrame(() =>
    nextFrame(() => {
      if (run === themeSwitchRun) delete root.dataset['themeSwitching'];
    }),
  );
}

function applyColorScheme(c: ColorScheme): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const before = effectiveTheme(document.documentElement.dataset['colorScheme']);
  if (before !== undefined && before !== effectiveTheme(c)) suspendTransitions();
  document.documentElement.dataset['colorScheme'] = c;

  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (metas.length === 0) return;
  const pinned = c === 'dark' ? SCHEME_BG.dark : c === 'light' ? SCHEME_BG.light : null;
  metas.forEach((meta) => {
    const media = meta.getAttribute('media') ?? '';
    const systemValue = media.includes('dark') ? SCHEME_BG.dark : SCHEME_BG.light;
    meta.setAttribute('content', pinned ?? systemValue);
  });
}

function isFontScale(v: string): v is FontScale {
  return FONT_SCALE_VALUES.includes(v);
}

function pxToFontScale(px: number): FontScale {
  if (px <= 13) return 'small';
  if (px <= 15) return 'medium';
  if (px <= 17) return 'large';
  return 'xlarge';
}

function loadFontScale(): FontScale {
  const v = safeGetString(KEY_FONT_SCALE);
  if (v === 'xxlarge') return 'xlarge';
  if (v !== null) return isFontScale(v) ? v : FONT_SCALE_DEFAULT;
  const legacy = safeGetString(LEGACY_KEY_UI_FONT_SIZE);
  if (legacy === null) return FONT_SCALE_DEFAULT;
  const px = Number(legacy);
  const migrated = Number.isFinite(px) ? pxToFontScale(px) : FONT_SCALE_DEFAULT;
  safeSetString(KEY_FONT_SCALE, migrated);
  safeRemove(LEGACY_KEY_UI_FONT_SIZE);
  return migrated;
}

function applyFontScale(scale: FontScale): void {
  if (typeof document === 'undefined' || !document.documentElement) return;
  document.documentElement.dataset['fontScale'] = scale;
}

const colorScheme = ref<ColorScheme>(loadColorScheme());
const fontScale = ref<FontScale>(loadFontScale());

let started = false;
function startDomSync(): void {
  if (started) return;
  started = true;
  watch(colorScheme, applyColorScheme, { immediate: true });
  watch(fontScale, applyFontScale, { immediate: true });
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    window.matchMedia(SYSTEM_DARK_QUERY).addEventListener?.('change', () => {
      if (colorScheme.value === 'system' && typeof document !== 'undefined' && document.documentElement) suspendTransitions();
    });
  }
}

function setColorScheme(c: ColorScheme): void {
  if (!COLOR_SCHEME_VALUES.includes(c)) return;
  colorScheme.value = c;
  safeSetString(KEY_COLOR_SCHEME, c);
}

function setFontScale(scale: FontScale): void {
  if (!isFontScale(scale)) return;
  fontScale.value = scale;
  safeSetString(KEY_FONT_SCALE, scale);
}

export function useAppearance() {
  startDomSync();
  return {
    colorScheme,
    fontScale,
    setColorScheme,
    setFontScale,
  };
}
