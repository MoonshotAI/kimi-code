<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Kbd } from '../../../../ui';
import { formatBrowserPlainValue, type BrowserValue } from '../browserToolView';
import BrowserUrl from './BrowserUrl.vue';

const props = defineProps<{ value: BrowserValue | null }>();
const { t } = useI18n();

const plain = computed(() => formatBrowserPlainValue(props.value, t));
</script>

<template>
  <span v-if="value === null" class="bv bv-empty">{{ plain }}</span>
  <span v-else-if="value.type === 'text'" class="bv bv-text">{{ value.text }}</span>
  <span v-else-if="value.type === 'code'" class="bv bv-code">{{ value.text }}</span>
  <BrowserUrl v-else-if="value.type === 'url'" :url="value.url" />
  <Kbd v-else-if="value.type === 'keys'" :keys="value.keys" literal />
  <span v-else-if="value.type === 'element'" class="bv bv-element">
    <span class="bv-text">{{ value.name || t('tools.browser.element') }}</span>
    <span class="bv-ref">{{ value.ref }}</span>
  </span>
  <span v-else-if="value.type === 'point' || value.type === 'size' || value.type === 'region'" class="bv bv-geo">{{ plain }}</span>
  <span v-else class="bv bv-num">{{ plain }}</span>
</template>

<style scoped>
.bv {
  min-width: 0;
  color: inherit;
  overflow-wrap: anywhere;
}
.bv-empty {
  color: var(--color-text-faint);
}
.bv-text {
  white-space: pre-wrap;
}
.bv-code,
.bv-ref {
  font-family: var(--font-mono);
  font-size: var(--tool-panel-font-size);
  text-autospace: no-autospace;
}
.bv-num {
  font-variant-numeric: tabular-nums;
  text-autospace: no-autospace;
}
.bv-geo {
  white-space: nowrap;
  text-autospace: no-autospace;
}
.bv-element {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px;
}
.bv-ref {
  color: var(--color-text-faint);
}
</style>
