import { createApp, type Component } from 'vue';
import { useAppearance, useFontPrefs } from './core';
import { IconResolverKey } from './ui';
import { getIcon, type IconName } from './ui/icons/icons';
import BrowserControlSurface from './components/browser/BrowserControlSurface.vue';
import './style.css';

const appearance = useAppearance();
useFontPrefs();
window.addEventListener('storage', appearance.followStorageChange);

const app = createApp(BrowserControlSurface as Component);
app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
app.mount('#app');
