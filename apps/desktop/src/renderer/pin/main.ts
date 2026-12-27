import { createApp } from 'vue';
import { IconResolverKey } from '../ui';
import { getIcon, type IconName } from '../ui/icons/icons';
import '../ui/style.css';
import './pin.css';
import PinnedScreenshot from './PinnedScreenshot.vue';

const app = createApp(PinnedScreenshot);
app.provide(IconResolverKey, (name) => getIcon(name as IconName)?.component);
app.mount('#app');
