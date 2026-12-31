<script setup lang="ts">
import { computed, onUnmounted, watchEffect } from 'vue';
import { useIsMobile } from '../client/composables';
import AppToasts from '../features/AppToasts.vue';
import {
  useAppToastGroups,
  type AppToastGroup,
  type AppToastGroupItem,
} from '../features/useAppToastGroups';
import { getBrowserToastBridge } from '../lib/nativeBrowser';
import { trackToastSurface } from '../ui';
import {
  BROWSER_TOAST_MAX_ACTIONS,
  BROWSER_TOAST_MAX_COPY_URL,
  BROWSER_TOAST_MAX_GROUP_ITEMS,
  normalizeBrowserToastItem,
  type BrowserToastGroup,
} from '../../shared/browser-toast';

const nativeBridge = getBrowserToastBridge();
const isMobile = useIsMobile();
const { groups, dockHeightPx, dockStyle, locale } = useAppToastGroups();

const usesNativeToastSurface = computed(() => nativeBridge !== null && !isMobile.value);

function isNativeEligible(item: AppToastGroupItem): boolean {
  const { options } = item;
  if (options.body !== undefined) return false;
  if (options.sourceIconUrl !== undefined || options.sourceIconName !== undefined) return false;
  if ((options.actions?.length ?? 0) > BROWSER_TOAST_MAX_ACTIONS) return false;
  if (options.copyLink !== undefined && options.copyLink.url.length > BROWSER_TOAST_MAX_COPY_URL) return false;
  return true;
}

const partitionedGroups = computed(() =>
  groups.value.map((group) => {
    if (!usesNativeToastSurface.value) {
      return { position: group.position, nativeItems: [], fallbackItems: group.items };
    }
    const nativeItems: AppToastGroupItem[] = [];
    const fallbackItems: AppToastGroupItem[] = [];
    for (const item of group.items) {
      if (isNativeEligible(item) && nativeItems.length < BROWSER_TOAST_MAX_GROUP_ITEMS) {
        nativeItems.push(item);
      } else {
        fallbackItems.push(item);
      }
    }
    return { position: group.position, nativeItems, fallbackItems };
  }),
);

function toBrowserToastItem({ key, options }: AppToastGroupItem) {
  const { tone, ...rest } = options;
  return normalizeBrowserToastItem(key, { ...rest, ...(tone === undefined ? {} : { variant: tone }) });
}

const nativeGroups = computed<BrowserToastGroup[]>(() =>
  partitionedGroups.value
    .filter((group) => group.nativeItems.length > 0)
    .map((group) => ({
      position: group.position,
      items: group.nativeItems.map(toBrowserToastItem),
    })),
);

const fallbackGroups = computed<AppToastGroup[]>(() =>
  partitionedGroups.value
    .filter((group) => group.fallbackItems.length > 0)
    .map((group) => ({
      position: group.position,
      items: group.fallbackItems,
    })),
);

trackToastSurface(computed(() => nativeGroups.value.some((group) => group.items.length > 0)));

function findLiveItem(key: string): AppToastGroupItem | undefined {
  for (const group of partitionedGroups.value) {
    const found = group.nativeItems.find((candidate) => candidate.key === key);
    if (found !== undefined) return found;
  }
  return undefined;
}

const offEvent =
  nativeBridge?.onBrowserToastEvent((event) => {
    const item = findLiveItem(event.key);
    if (item === undefined) return;
    if (event.type === 'close') {
      item.close();
      return;
    }
    const action = item.options.actions?.[event.actionIndex];
    if (action !== undefined) {
      void action.onClick({ dismiss: () => item.close() });
    }
  }) ?? null;

watchEffect(() => {
  if (nativeBridge === null) return;
  const resolvedLocale = locale.value.startsWith('zh') ? 'zh' : 'en';
  const rawDock = dockHeightPx.value;
  const safeDock =
    typeof rawDock === 'number' && Number.isFinite(rawDock)
      ? Math.min(4096, Math.max(0, rawDock))
      : undefined;
  nativeBridge.browserToastSync({
    groups: nativeGroups.value,
    ...(safeDock === undefined ? {} : { dockHeightPx: safeDock }),
    locale: resolvedLocale,
  });
});

onUnmounted(() => {
  offEvent?.();
  nativeBridge?.browserToastSync({ groups: [] });
});
</script>

<template>
  <AppToasts v-if="fallbackGroups.length > 0" :groups="fallbackGroups" :dock-style="dockStyle" />
</template>
