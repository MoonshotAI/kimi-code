<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton } from '../../ui';
import type { AppNpsSurveyView } from '../../core/api';

const props = defineProps<{
  view: AppNpsSurveyView;
}>();

const emit = defineEmits<{
  shown: [appearanceId: string];
  openLink: [appearanceId: string];
  dismiss: [appearanceId: string];
}>();

const { t, locale } = useI18n();
const root = ref<HTMLElement | null>(null);
let shownObserver: IntersectionObserver | undefined;

const isZh = computed(() => locale.value.toLowerCase().startsWith('zh'));
const linkLabel = computed(() => (isZh.value ? props.view.linkText.zh : props.view.linkText.en));
const subLabel = computed(() => (isZh.value ? props.view.subText.zh : props.view.subText.en));

onMounted(() => {
  const rootEl = root.value;
  if (typeof IntersectionObserver === 'function' && rootEl !== null) {
    shownObserver = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      shownObserver?.disconnect();
      shownObserver = undefined;
      emit('shown', props.view.appearanceId);
    });
    shownObserver.observe(rootEl);
  } else {
    emit('shown', props.view.appearanceId);
  }
});

onBeforeUnmount(() => {
  shownObserver?.disconnect();
  shownObserver = undefined;
});
</script>

<template>
  <div
    ref="root"
    class="nps-card"
    :class="{ 'is-thanks': view.phase === 'thanks' }"
    :role="view.phase === 'thanks' ? 'status' : 'region'"
  >
    <div v-if="view.phase === 'thanks'" class="nps-thanks">
      <Icon name="circle-check-filled" class="nps-thanks-icon" />
      <span class="nps-thanks-text">{{ t('conversation.npsSurveyThanks') }}</span>
    </div>
    <template v-else>
      <div class="nps-copy">
        <button
          type="button"
          class="nps-link"
          @click="emit('openLink', view.appearanceId)"
        >
          <span class="nps-link-text">{{ linkLabel }}</span>
          <Icon name="external-arrow" size="sm" class="nps-link-icon" />
        </button>
        <span class="nps-sub">{{ subLabel }}</span>
      </div>
      <IconButton
        size="sm"
        class="nps-close"
        :label="t('conversation.npsSurveyDismiss')"
        @click="emit('dismiss', view.appearanceId)"
      >
        <Icon name="close" />
      </IconButton>
    </template>
  </div>
</template>

<style scoped>
.nps-card {
  display: inline-flex;
  align-items: flex-start;
  gap: var(--space-2);
  max-width: 100%;
  box-sizing: border-box;
  padding: var(--space-1-5) var(--space-1-5) var(--space-1-5) var(--space-3);
  border: var(--p-hairline) solid var(--color-separator);
  border-radius: var(--radius-lg);
  background: var(--color-bg);
  user-select: none;
}

.nps-card.is-thanks {
  padding-right: var(--space-3);
}

.nps-copy {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: var(--space-2);
  row-gap: 0;
  min-width: 0;
  padding-block: 3px;
}

.nps-link {
  display: inline-flex;
  align-items: center;
  gap: var(--space-05);
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-accent);
  font-family: inherit;
  font-size: var(--ui-b2);
  line-height: round(calc(var(--ui-b2) * 1.42), 1px);
  text-align: left;
  cursor: pointer;
}

.nps-link:hover {
  color: var(--color-accent-hover);
}

.nps-link:focus-visible {
  outline: none;
  border-radius: var(--radius-xs);
  box-shadow: var(--p-focus-ring);
}

.nps-link-text {
  text-decoration: underline;
  text-underline-position: from-font;
}

.nps-link-icon {
  flex: none;
}

.nps-sub,
.nps-thanks-text {
  font-size: var(--ui-b2);
  line-height: round(calc(var(--ui-b2) * 1.42), 1px);
  color: var(--color-text-muted);
}

.nps-close {
  flex: none;
}

.nps-thanks {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  padding-block: 3px;
}

.nps-thanks-icon {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--color-success);
}
</style>
