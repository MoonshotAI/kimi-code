<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppModel } from '@moonshot-ai/app-core/api';
import { modelCapabilityItems } from '@moonshot-ai/app-client/lib';
import { Icon } from '@moonshot-ai/app-ui';
import { modelCapabilityText, modelRetirement, modelRetirementNotice } from './modelMenuShared';
import './model-menu-caption.css';

const props = defineProps<{
  model: AppModel;
  models: readonly AppModel[];
  providerName: string;
}>();

const { t, locale } = useI18n();
const modelName = computed(() => props.model.displayName ?? props.model.model);
const capabilities = computed(() => modelCapabilityItems(props.model));
const retirementNotice = computed(() => {
  const retirement = modelRetirement(props.model, props.models, locale.value);
  return retirement === undefined ? undefined : modelRetirementNotice(retirement, t);
});
</script>

<template>
  <div class="model-cap-info">
    <div class="model-cap-info__names">
      <p class="model-cap-info__model" :title="modelName">{{ modelName }}</p>
      <p class="model-cap-info__provider model-menu-caption" :title="props.providerName">{{ props.providerName }}</p>
    </div>
    <div v-if="capabilities.length > 0" class="model-cap-info__divider" />
    <ul v-if="capabilities.length > 0" class="model-cap-info__list">
      <li v-for="item in capabilities" :key="item.kind" class="model-cap-info__item">
        <Icon name="check-check" size="md" class="model-cap-info__icon" />
        <span>{{ modelCapabilityText(item, t) }}</span>
      </li>
    </ul>
    <template v-if="retirementNotice !== undefined">
      <div class="model-cap-info__divider" />
      <p class="model-cap-info__item model-cap-info__retiring">
        <Icon name="alert-triangle" size="md" class="model-cap-info__icon" />
        <span>{{ retirementNotice }}</span>
      </p>
    </template>
  </div>
</template>

<style scoped>
.model-cap-info {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}
.model-cap-info__names {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--text-base);
  line-height: calc(20px + var(--ui-shift));
}
.model-cap-info__model {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: var(--color-text);
  font-weight: var(--weight-medium);
  overflow-wrap: anywhere;
}
.model-cap-info__provider {
  margin: 0;
}
.model-cap-info__divider {
  width: 100%;
  height: var(--p-hairline);
  background: var(--color-line);
}
.model-cap-info__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.model-cap-info__item {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: calc(18px + var(--ui-shift));
}
.model-cap-info__icon {
  flex: none;
  color: var(--color-text-muted);
}
.model-cap-info__retiring {
  align-items: flex-start;
  margin: 0;
}
.model-cap-info__retiring .model-cap-info__icon {
  margin-top: calc((calc(18px + var(--ui-shift)) - var(--p-ic-md)) / 2);
}
</style>
