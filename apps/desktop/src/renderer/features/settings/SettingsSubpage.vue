<script setup lang="ts">
import { inject, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { isImeKeyEvent } from '../../ui';
import { BackLink } from './ui';
import { SettingsSubpageDepthKey, SettingsSubpageHostKey } from './useSettingsSubpage';

const props = defineProps<{ parentTitle: string; title: string; description?: string; fit?: boolean }>();
const emit = defineEmits<{ back: [] }>();

const { t } = useI18n();
const backRef = ref<InstanceType<typeof BackLink>>();
const host = inject(SettingsSubpageHostKey, null);
const subpageDepth = inject(SettingsSubpageDepthKey, null);

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented || isImeKeyEvent(event)) return;
  event.preventDefault();
  emit('back');
}

onMounted(() => {
  if (subpageDepth) subpageDepth.value += 1;
  if (props.fit) host?.fit();
  backRef.value?.el?.focus({ preventScroll: true });
});
onBeforeUnmount(() => {
  if (subpageDepth) subpageDepth.value -= 1;
  host?.release();
});
</script>

<template>
  <section class="settings-subpage" :aria-label="title" @keydown="onKeydown">
    <header class="settings-subpage-head">
      <div class="settings-subpage-headline">
        <BackLink
          ref="backRef"
          class="settings-subpage-back"
          :label="parentTitle"
          :aria-label="t('settings.backTo', { page: parentTitle })"
          @click="emit('back')"
          @keydown="onKeydown"
        />
        <span class="settings-subpage-sep" aria-hidden="true">/</span>
        <span v-if="$slots.lead" class="settings-subpage-lead"><slot name="lead" /></span>
        <h3 class="settings-subpage-title">{{ title }}</h3>
        <slot name="title-trail" />
      </div>
      <p v-if="description" class="settings-subpage-desc">{{ description }}</p>
    </header>
    <slot />
  </section>
</template>

<style scoped>
.settings-subpage {
  display: flex;
  flex: none;
  flex-direction: column;
  min-width: 0;
}
.settings-subpage-head {
  margin-bottom: var(--space-6);
}
.settings-subpage-head:has(.settings-subpage-desc) {
  margin-bottom: var(--space-4);
}
.settings-subpage-headline {
  display: flex;
  align-items: center;
  min-height: var(--space-8);
}
.settings-subpage-back {
  flex: none;
  margin-left: calc(-1 * var(--space-1));
}
.settings-subpage-sep {
  flex: none;
  padding-right: var(--space-2);
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
}
.settings-subpage-lead {
  display: inline-flex;
  flex: none;
  align-items: center;
  margin-right: var(--space-2);
}
.settings-subpage-title {
  margin: 0;
  min-width: 0;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  font-weight: var(--weight-regular);
  line-height: 20px;
}
.settings-subpage-title + :deep(*) {
  margin-left: var(--space-1-5);
}
.settings-subpage-desc {
  margin: var(--space-4) 0 0;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}
</style>
