<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AppPluginMaintainerProfile } from '../../core/api';
import { normalizeViewMaintainerProfiles } from '../../client/composables';

const SAFE_DATA_AVATAR_RE =
  /^data:image\/(?:svg\+xml|png|jpeg|jpg|gif|webp|avif|x-icon|vnd\.microsoft\.icon);(?:base64,[A-Za-z0-9+/=]+|utf8,.+)$/i;

const props = withDefaults(
  defineProps<{
    profiles?: readonly AppPluginMaintainerProfile[];
    names?: readonly string[];
    variant?: 'row' | 'detail';
    maxVisible?: number;
  }>(),
  {
    profiles: undefined,
    names: undefined,
    variant: 'row',
    maxVisible: undefined,
  },
);

const failedUrls = ref<Record<string, true>>({});

const normalizedProfiles = computed<readonly AppPluginMaintainerProfile[]>(
  () => normalizeViewMaintainerProfiles(props.profiles, props.names) ?? [],
);

const limit = computed(() => props.maxVisible ?? (props.variant === 'row' ? 3 : 20));
const visibleProfiles = computed(() => normalizedProfiles.value.slice(0, limit.value));
const overflowCount = computed(() =>
  Math.max(0, normalizedProfiles.value.length - visibleProfiles.value.length),
);

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function canRenderAvatar(url: string | undefined): url is string {
  if (!url || failedUrls.value[url] || hasControlChar(url)) return false;
  if (url.startsWith('data:')) return SAFE_DATA_AVATAR_RE.test(url);
  if (url.includes('\\') || !/^https?:\/\/[^/?#\s]/i.test(url)) return false;
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      parsed.hostname !== '' &&
      parsed.username === '' &&
      parsed.password === ''
    );
  } catch {
    return false;
  }
}

function onAvatarError(url: string | undefined): void {
  if (!url) return;
  failedUrls.value = { ...failedUrls.value, [url]: true };
}

function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first ? first.toUpperCase() : '?';
}
</script>

<template>
  <span
    v-if="visibleProfiles.length > 0"
    class="plugin-maintainers"
    :class="`plugin-maintainers--${variant}`"
  >
    <span
      v-for="item in visibleProfiles"
      :key="item.name"
      class="plugin-maintainers__item"
      :title="item.name"
    >
      <span class="plugin-maintainers__avatar">
        <img
          v-if="canRenderAvatar(item.avatarUrl)"
          :src="item.avatarUrl"
          alt=""
          referrerpolicy="no-referrer"
          class="plugin-maintainers__avatar-img"
          @error="onAvatarError(item.avatarUrl)"
        />
        <span v-else class="plugin-maintainers__avatar-initial" aria-hidden="true">
          {{ initialOf(item.name) }}
        </span>
      </span>
      <span class="plugin-maintainers__name">{{ item.name }}</span>
    </span>
    <span v-if="overflowCount > 0" class="plugin-maintainers__overflow">
      +{{ overflowCount }}
    </span>
  </span>
</template>

<style scoped>
.plugin-maintainers {
  display: inline-flex;
  align-items: center;
  min-width: 0;
}

.plugin-maintainers--row {
  gap: 10px;
  margin-top: 2px;
  overflow: hidden;
  white-space: nowrap;
}

.plugin-maintainers--detail {
  flex-wrap: wrap;
  gap: 8px;
}

.plugin-maintainers__item {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  gap: 5px;
}

.plugin-maintainers--detail .plugin-maintainers__item {
  gap: 6px;
  padding: 2px 10px 2px 3px;
  border-radius: var(--radius-full);
  background: var(--color-fill-1);
}

.plugin-maintainers__avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 15px;
  height: 15px;
  overflow: hidden;
  border-radius: var(--radius-full);
  background: var(--color-fill-2);
  color: var(--color-text-muted);
}

.plugin-maintainers--detail .plugin-maintainers__avatar {
  width: 16px;
  height: 16px;
}

.plugin-maintainers__avatar-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.plugin-maintainers__avatar-initial {
  font-size: 9px;
  font-weight: var(--weight-medium);
  line-height: 1;
  user-select: none;
}

.plugin-maintainers--detail .plugin-maintainers__avatar-initial {
  font-size: 10px;
}

.plugin-maintainers__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-xs);
  line-height: 18px;
}

.plugin-maintainers--row .plugin-maintainers__name {
  max-width: 112px;
  color: var(--color-text-faint);
}

.plugin-maintainers--detail .plugin-maintainers__name {
  max-width: 200px;
  color: var(--color-text-muted);
}

.plugin-maintainers__overflow {
  flex: none;
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}
</style>
