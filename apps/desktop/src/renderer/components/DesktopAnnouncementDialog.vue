<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Dialog, Icon } from '@moonshot-ai/app-ui';
import type { DesktopAnnouncement, DesktopAnnouncementButton } from '@moonshot-ai/app-core/api';
import { useInternalPage } from '../internal-page/useInternalPage';
import { announcementText, visibleAnnouncementButtons } from '../lib/desktopAnnouncement';

const props = defineProps<{ announcement: DesktopAnnouncement }>();
const emit = defineEmits<{ button: [button: DesktopAnnouncementButton]; dismiss: [] }>();

const { t, locale } = useI18n();
const muted = ref(true);
const title = computed(() => announcementText(props.announcement.title, locale.value));
const body = computed(() => announcementText(props.announcement.maintext, locale.value));
const { canOpen } = useInternalPage();
const buttons = computed(() => visibleAnnouncementButtons(props.announcement, canOpen));
const panelStyle = computed(() => ({ width: props.announcement.size === 'large' ? 'min(560px, 100%)' : 'min(360px, 100%)' }));
</script>

<template>
  <Dialog
    :open="true"
    :padded="false"
    hide-close
    topmost
    :aria-label="title"
    :panel-class="`desktop-announcement desktop-announcement--${announcement.size}`"
    :panel-style="panelStyle"
    initial-focus=".desktop-announcement__text"
    @update:open="emit('dismiss')"
  >
    <div class="desktop-announcement__media" :class="`desktop-announcement__media--${announcement.size}`">
      <img
        v-if="announcement.media.type === 'image'"
        class="desktop-announcement__asset"
        :src="announcement.media.url"
        alt=""
      >
      <template v-else>
        <video
          class="desktop-announcement__asset"
          :src="announcement.media.url"
          :muted="muted"
          autoplay
          loop
          playsinline
        />
        <button
          type="button"
          class="desktop-announcement__mute"
          :aria-label="muted ? t('mediaPreview.unmute') : t('mediaPreview.mute')"
          :aria-pressed="!muted"
          @click="muted = !muted"
        >
          <Icon :name="muted ? 'volume-off' : 'volume'" size="md" />
        </button>
      </template>
    </div>
    <div class="desktop-announcement__text" tabindex="-1">
      <h2 class="desktop-announcement__title">{{ title }}</h2>
      <p class="desktop-announcement__body">{{ body }}</p>
    </div>
    <template v-if="buttons.length > 0" #foot>
      <Button
        v-for="button in buttons"
        :key="`${button.role}-${button.action}`"
        class="desktop-announcement__button"
        :variant="button.role === 'primary' ? 'primary' : 'secondary'"
        @click="emit('button', button)"
      >
        {{ announcementText(button.text, locale) }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
:global(.ui-dialog__overlay:has(> .desktop-announcement)) {
  background: var(--color-scrim);
}
:global(.ui-dialog.desktop-announcement) {
  --desktop-announcement-pad: var(--space-4);
  border: none;
  border-radius: 20px;
}
:global(.ui-dialog.desktop-announcement--large) {
  --desktop-announcement-pad: var(--space-6);
}
:global(.desktop-announcement .ui-dialog__foot) {
  padding: 0 var(--desktop-announcement-pad) var(--desktop-announcement-pad);
}
.desktop-announcement__media {
  position: relative;
  overflow: hidden;
  background: var(--color-fill-1);
}
.desktop-announcement__media--small {
  aspect-ratio: 360 / 200;
}
.desktop-announcement__media--large {
  aspect-ratio: 560 / 300;
}
.desktop-announcement__asset {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.desktop-announcement__mute {
  position: absolute;
  left: var(--space-4);
  bottom: var(--space-4);
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: var(--radius-button);
  background: var(--color-scrim);
  color: var(--color-text-on-scrim);
  cursor: pointer;
}
.desktop-announcement__text {
  outline: none;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--desktop-announcement-pad) var(--desktop-announcement-pad) var(--space-4);
}
.desktop-announcement__title {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: 24px;
  overflow-wrap: anywhere;
}
.desktop-announcement__body {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-lg);
  line-height: 24px;
  overflow-wrap: anywhere;
}
.desktop-announcement__button {
  height: 32px;
}
</style>
