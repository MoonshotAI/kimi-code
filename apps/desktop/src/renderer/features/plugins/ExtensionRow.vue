<script setup lang="ts">
import { computed } from 'vue';
import type { IconName } from '../../ui/icons/icons';
import ItemIcon from './ItemIcon.vue';
import { splitSearchMatches } from '../../lib/highlightMatch';
import './pluginsRow.css';

const props = withDefaults(defineProps<{
  as?: 'article' | 'li';
  variant?: 'card' | 'flat' | 'grid' | 'static';
  icon?: IconName;
  iconUrl?: string;
  title: string;
  highlight?: string;
  description?: string;
  clickable?: boolean;
  hoverable?: boolean;
  wrapTitle?: boolean;
  marketplace?: boolean;
  rowId?: string;
}>(), {
  as: 'article',
  variant: 'flat',
  icon: 'plugin',
  iconUrl: undefined,
  highlight: '',
  description: '',
  clickable: true,
  hoverable: true,
  wrapTitle: false,
  marketplace: false,
  rowId: undefined,
});

const emit = defineEmits<{ select: [] }>();

const iconSize = computed(() => (props.variant === 'card' ? 'md' : 'sm'));
const titleParts = computed(() => splitSearchMatches(props.title, props.highlight));
</script>

<template>
  <component
    :is="as"
    class="ext-item"
    :class="[
      `ext-item--${variant}`,
      {
        'ext-item--static': !clickable,
        'ext-market-row': marketplace,
      },
    ]"
  >
    <div class="ext-item__summary" :class="{ 'ext-row-hover': hoverable }">
      <div
        v-if="$slots['title-action']"
        class="ext-item__main ext-item__main--composite"
        :class="{ 'ext-item__main--clickable': clickable }"
      >
        <button
          v-if="clickable"
          type="button"
          class="ext-item__hit"
          :aria-label="title"
          :data-plugin-row="rowId"
          @click="emit('select')"
        />
        <ItemIcon :src="iconUrl" :icon="icon" :size="iconSize" />
        <span class="ext-item__text">
          <span class="ext-item__title">
            <span class="ext-item__name" :class="{ 'ext-item__name--wrap': wrapTitle }">
              <template v-for="(part, index) in titleParts" :key="index">
                <span v-if="part.match" class="ext-item__match">{{ part.text }}</span>
                <template v-else>{{ part.text }}</template>
              </template>
            </span>
            <slot name="badge" />
            <span class="ext-item__title-action" @click.stop>
              <slot name="title-action" />
            </span>
            <slot name="source" />
          </span>
          <slot name="detail">
            <span v-if="description" class="ext-item__desc">{{ description }}</span>
          </slot>
        </span>
      </div>
      <component
        v-else
        :is="clickable ? 'button' : 'div'"
        :type="clickable ? 'button' : undefined"
        class="ext-item__main"
        :data-plugin-row="rowId"
        @click="clickable && emit('select')"
      >
        <ItemIcon :src="iconUrl" :icon="icon" :size="iconSize" />
        <span class="ext-item__text">
          <span class="ext-item__title">
            <span class="ext-item__name" :class="{ 'ext-item__name--wrap': wrapTitle }">
              <template v-for="(part, index) in titleParts" :key="index">
                <span v-if="part.match" class="ext-item__match">{{ part.text }}</span>
                <template v-else>{{ part.text }}</template>
              </template>
            </span>
            <slot name="badge" />
            <slot name="source" />
          </span>
          <slot name="detail">
            <span v-if="description" class="ext-item__desc">{{ description }}</span>
          </slot>
        </span>
      </component>
      <div v-if="$slots.actions" class="ext-item__actions" @click.stop>
        <slot name="actions" />
      </div>
    </div>
    <slot name="footer" />
  </component>
</template>

<style scoped>
.ext-item {
  display: flex;
  flex-direction: column;
  background: transparent;
}

.ext-item__summary {
  display: flex;
  align-items: center;
  gap: 12px;
}

.ext-item__main--composite {
  position: relative;
}

.ext-item__hit {
  position: absolute;
  inset: 0;
  padding: 0;
  border: none;
  border-radius: var(--radius-md);
  background: transparent;
  cursor: pointer;
}

.ext-item__hit:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}

.ext-item__title-action {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  flex: none;
  margin-left: calc(-1 * var(--space-1));
}

.ext-item__main {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  flex: 1;
  min-width: 0;
  align-self: stretch;
  padding: 12px 0;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  text-align: left;
  cursor: pointer;
}

.ext-item--static .ext-item__main {
  cursor: default;
}

.ext-item__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ext-item__title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  line-height: 20px;
}

.ext-item__name {
  overflow: hidden;
  min-width: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-item__name--wrap {
  overflow: visible;
  line-height: 20px;
  overflow-wrap: anywhere;
  white-space: normal;
}

.ext-item__match {
  color: var(--color-link);
}

.ext-item__desc {
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: var(--text-xs);
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ext-item__actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
  padding: 12px 0 12px 12px;
}

.ext-item__actions :deep(.plugin-actions) {
  padding: 0;
}

.ext-item--card .ext-item__summary {
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 68px;
}

.ext-item--card .ext-item__main {
  gap: var(--space-3);
  padding: var(--space-4);
}

.ext-item--card .ext-item__text {
  gap: var(--space-1);
}

.ext-item--card .ext-item__actions {
  padding: var(--space-4);
}

.ext-item--grid .ext-item__main {
  padding: 14px 0;
}

.ext-item--grid .ext-item__actions {
  gap: var(--space-2);
  padding: 14px 0 14px var(--space-2);
}

.ext-item--static .ext-item__summary {
  min-height: 64px;
  box-sizing: border-box;
}

.ext-item--static .ext-item__actions {
  gap: var(--space-2);
  flex-wrap: wrap;
  justify-content: flex-end;
}
</style>
