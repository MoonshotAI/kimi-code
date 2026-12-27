import { createApp, defineAsyncComponent, type Component } from 'vue';
import { useAppearance, useFontPrefs } from './core';
import { STORAGE_KEYS } from './core/lib';
import { IconResolverKey } from './ui/iconResolver';
import { createKimiI18n, detect } from './i18n';
import { getIcon, type IconName } from './ui/icons/icons';
import type { BrowserToastRendererBridge } from '../shared/browser-toast';
import BrowserOverlayMenu from './components/browser-overlay/BrowserOverlayMenu.vue';
import './style.css';

const BrowserToastOverlay: Component = defineAsyncComponent(
  () =>
    import('./components/browser-overlay/BrowserToastOverlay.vue') as Promise<{
      default: Component;
    }>,
);

const appearance = useAppearance();
useFontPrefs();
const i18n = createKimiI18n({ locale: detect() });
window.addEventListener('storage', event => {
  if (event.key === 'kimi-web.color-scheme' && (event.newValue === 'light' || event.newValue === 'dark' || event.newValue === 'system')) appearance.setColorScheme(event.newValue);
  if (event.key === 'kimi-web.font-scale' && (event.newValue === 'small' || event.newValue === 'medium' || event.newValue === 'large' || event.newValue === 'xlarge')) appearance.setFontScale(event.newValue);
  if (event.key === STORAGE_KEYS.locale) i18n.global.locale.value = detect();
});

const isToastSurface = new URLSearchParams(window.location.search).get('surface') === 'toast';
if (isToastSurface) {
  const toastBridge = (window as unknown as { kimiBrowserToast?: BrowserToastRendererBridge }).kimiBrowserToast;
  if (toastBridge !== undefined) {
    (window as unknown as { kimiDesktop?: { writeClipboardText: (text: string) => Promise<boolean> } }).kimiDesktop = {
      writeClipboardText: (text) => toastBridge.writeClipboardText(text),
    };
  }
}

const app = createApp(isToastSurface ? BrowserToastOverlay : BrowserOverlayMenu);
app.use(i18n);
app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
app.mount('#app');
