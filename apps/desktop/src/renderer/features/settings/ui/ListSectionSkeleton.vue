<script setup lang="ts">
import { computed } from 'vue';
import { useKimiI18n } from '../../../i18n';
import { Skeleton } from '../../../ui';

const props = withDefaults(defineProps<{ rows?: 1 | 2 | 3 | 4 | 5 }>(), { rows: 3 });

const { t } = useKimiI18n();
const items = computed(() => Array.from({ length: props.rows }, (_, index) => index));
</script>

<template>
  <div class="list-skeleton" role="status" :aria-label="t('common.loading')">
    <div class="list-skeleton__head">
      <Skeleton width="48px" height="12px" />
    </div>
    <div class="list-skeleton__list">
      <div v-for="item in items" :key="item" class="list-skeleton__row">
        <span class="list-skeleton__logo"><Skeleton width="32px" height="32px" /></span>
        <div class="list-skeleton__text">
          <div class="list-skeleton__line list-skeleton__line--title"><Skeleton width="50%" height="12px" /></div>
          <div class="list-skeleton__line list-skeleton__line--desc"><Skeleton width="100%" height="10px" /></div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.list-skeleton {
  width: 100%;
}
.list-skeleton__head {
  display: flex;
  align-items: center;
  height: 32px;
  margin-bottom: var(--space-2);
}
.list-skeleton__row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  height: 64px;
}
.list-skeleton__row + .list-skeleton__row {
  border-top: var(--p-hairline) solid var(--color-separator);
}
.list-skeleton__logo {
  display: inline-flex;
  flex: none;
}
.list-skeleton__text {
  flex: 1;
  min-width: 0;
  max-width: 560px;
}
.list-skeleton__line {
  display: flex;
  align-items: center;
}
.list-skeleton__line--title {
  height: 20px;
}
.list-skeleton__line--desc {
  height: 18px;
  margin-top: var(--space-05);
}
</style>
