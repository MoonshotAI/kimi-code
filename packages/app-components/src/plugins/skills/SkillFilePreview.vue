<script setup lang="ts">
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Spinner } from '@moonshot-ai/app-ui';
import type { AppSkillFileContent } from '@moonshot-ai/app-core/api';
import { Markdown } from '@moonshot-ai/app-markdown';
import HighlightedCode from '../../HighlightedCode.vue';

defineProps<{
  selectedFile: string | null;
  fileName: string;
  content: AppSkillFileContent | null;
  loading: boolean;
  error: boolean;
  markdown: boolean;
  canReveal: boolean;
}>();

const emit = defineEmits<{
  copy: [];
  reveal: [path: string];
  download: [path: string];
  retry: [];
  linkActivate: [event: MouseEvent];
  linkContextMenu: [event: MouseEvent];
}>();

const { t } = useI18n();
const bodyEl = ref<HTMLElement | null>(null);
defineExpose({ bodyEl });
</script>

<template>
  <div class="skill-files__preview">
    <template v-if="selectedFile !== null">
      <header class="skill-files__bar">
        <span class="skill-files__file-name">{{ fileName }}</span>
        <div v-if="!error && content !== null" class="skill-files__bar-actions">
          <IconButton
            v-if="!content.isBinary"
            size="sm"
            :label="t('common.copy')"
            :tooltip="t('common.copy')"
            @click="emit('copy')"
          >
            <Icon name="copy" size="sm" />
          </IconButton>
          <IconButton
            v-if="canReveal"
            size="sm"
            :label="t('mediaPreview.reveal')"
            :tooltip="t('mediaPreview.reveal')"
            @click="emit('reveal', selectedFile)"
          >
            <Icon name="folder-jump" size="sm" />
          </IconButton>
        </div>
      </header>
      <div ref="bodyEl" class="skill-files__body">
        <div v-if="loading" class="skill-files__state">
          <Spinner size="sm" />
        </div>
        <div v-else-if="error" class="skill-files__error" role="alert">
          <p class="skill-files__error-title">{{ t('plugins.skills.unreadFileTitle', { name: fileName }) }}</p>
          <p class="skill-files__error-hint">{{ t('plugins.skills.unreadFileHint') }}</p>
          <Button size="xs" variant="secondary" @click="emit('retry')">
            {{ t('plugins.retry') }}
          </Button>
        </div>
        <div v-else-if="content?.isBinary" class="skill-files__error">
          <p class="skill-files__error-hint">{{ t('plugins.skills.binaryPreviewHint') }}</p>
          <Button size="xs" variant="secondary" @click="emit('download', selectedFile)">
            {{ t('plugins.skills.download') }}
          </Button>
        </div>
        <div
          v-else-if="content !== null && markdown"
          class="skill-files__markdown"
          @click.capture="emit('linkActivate', $event)"
          @auxclick.capture="emit('linkActivate', $event)"
          @contextmenu.capture="emit('linkContextMenu', $event)"
        >
          <Markdown :key="selectedFile" :text="content.content" />
        </div>
        <HighlightedCode
          v-else-if="content !== null"
          :code="content.content"
          :path="selectedFile"
          :framed="false"
          wrap
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
.skill-files__preview {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

.skill-files__bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: none;
  gap: var(--space-2);
  height: 48px;
  padding: 0 12px 0 16px;
  border-bottom: var(--p-hairline) solid var(--color-line);
  box-sizing: border-box;
}

.skill-files__file-name {
  overflow: hidden;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-files__bar-actions {
  display: flex;
  align-items: center;
  flex: none;
  gap: 4px;
}

.skill-files__body {
  flex: 1;
  min-height: 0;
  padding: 16px 20px;
  overflow: auto;
}

.skill-files__error {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-height: 160px;
  gap: 8px;
  color: var(--color-text-faint);
  font-size: var(--text-base);
  text-align: center;
}

.skill-files__error-title,
.skill-files__error-hint {
  margin: 0;
}

.skill-files__error-title {
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
}

.skill-files__error-hint {
  color: var(--color-text-faint);
  font-size: var(--text-xs);
  line-height: 18px;
}

.skill-files__error .ui-button {
  margin-top: 8px;
}

.skill-files__markdown {
  font-size: var(--text-base);
}
</style>
