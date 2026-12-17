<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Spinner } from '@moonshot-ai/app-ui';
import type { SkillFileTreeRow } from '@moonshot-ai/app-client/composables';

defineProps<{
  rows: readonly SkillFileTreeRow[];
  loading: boolean;
  expanded: ReadonlySet<string>;
  selectedFile: string | null;
  canReveal: boolean;
}>();

const emit = defineEmits<{
  toggleFolder: [path: string];
  selectFile: [path: string];
  reveal: [path: string];
}>();

const { t } = useI18n();
const rootEl = ref<HTMLElement | null>(null);
defineExpose({ rootEl });
</script>

<template>
  <div ref="rootEl" class="skill-files__tree" role="tree">
    <div v-if="loading" class="skill-files__state">
      <Spinner size="sm" />
    </div>
    <p v-else-if="rows.length === 0" class="skill-files__state">{{ t('plugins.skills.emptyFiles') }}</p>
    <template v-else>
      <div
        v-for="row in rows"
        :key="row.path"
        class="skill-files__row"
        :class="{ 'is-selected': row.path === selectedFile, 'is-folder': row.kind === 'directory' }"
        :style="{ paddingLeft: `${8 + row.depth * 20}px` }"
        :data-path="row.path"
        role="treeitem"
        :aria-selected="row.kind === 'file' ? row.path === selectedFile : undefined"
        :aria-expanded="row.kind === 'directory' ? expanded.has(row.path) : undefined"
      >
        <button
          type="button"
          class="skill-files__row-main"
          @click="row.kind === 'directory' ? emit('toggleFolder', row.path) : emit('selectFile', row.path)"
        >
          <Icon
            v-if="row.kind === 'directory'"
            :name="expanded.has(row.path) ? 'chevron-down' : 'chevron-right'"
            size="sm"
            class="skill-files__chevron"
          />
          <Icon v-else name="file-text" size="sm" class="skill-files__icon" />
          <span class="skill-files__name">{{ row.name }}</span>
        </button>
        <IconButton
          v-if="row.kind === 'file' && canReveal"
          size="sm"
          class="skill-files__row-action"
          :label="t('mediaPreview.reveal')"
          :tooltip="t('mediaPreview.reveal')"
          @click.stop="emit('reveal', row.path)"
        >
          <Icon name="folder-jump" size="sm" />
        </IconButton>
      </div>
    </template>
  </div>
</template>

<style scoped>
.skill-files__tree {
  flex: none;
  width: 240px;
  padding: 6px;
  overflow-y: auto;
  border-right: var(--p-hairline) solid var(--color-line);
  box-sizing: border-box;
}

.skill-files__row {
  display: flex;
  align-items: center;
  height: 32px;
  padding-right: 2px;
  border-radius: var(--radius-md);
}

.skill-files__row:hover {
  background: var(--color-fill-1);
}

.skill-files__row.is-selected {
  background: var(--color-fill-2);
}

.skill-files__row-main {
  display: flex;
  align-items: center;
  flex: 1;
  gap: 6px;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}

.skill-files__chevron,
.skill-files__icon {
  flex: none;
  color: var(--color-text-muted);
}

.skill-files__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-files__row-action {
  display: none;
}

.skill-files__row:hover .skill-files__row-action,
.skill-files__row:focus-within .skill-files__row-action {
  display: inline-flex;
}

@media (hover: none) {
  .skill-files__row-action {
    display: inline-flex;
  }
}
</style>
