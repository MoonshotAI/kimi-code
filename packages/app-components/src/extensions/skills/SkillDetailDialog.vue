<script setup lang="ts">
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { Dialog, Icon, IconButton } from '@moonshot-ai/app-ui';
import type { AppSkillEntry } from '@moonshot-ai/app-core/api';
import { RevealInFolderKey } from '@moonshot-ai/app-client/contracts';
import { toast } from '@moonshot-ai/app-client/client';

const props = defineProps<{
  open: boolean;
  skill: AppSkillEntry | null;
  projectName?: string;
  pluginDisabled?: boolean;
}>();

const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();
const revealInFolder = inject(RevealInFolderKey, undefined);

const scopeText = computed(() => {
  const skill = props.skill;
  if (skill === null) return '';
  if (skill.source === 'builtin') return t('extensions.skills.scopeBuiltin');
  if (skill.source === 'plugin') {
    return t('extensions.skills.scopePlugin', { name: skill.plugin?.name ?? '' });
  }
  if (skill.scope === 'project') {
    return t('extensions.skills.scopeProject', { name: props.projectName ?? skill.projectDir ?? '' });
  }
  return t('extensions.skills.scopeGlobal');
});

const statusText = computed(() => {
  if (props.skill === null) return '';
  if (props.pluginDisabled === true || !props.skill.enabled) return t('extensions.skills.disabled');
  return t('extensions.skills.enabled');
});

async function revealPath(): Promise<void> {
  const path = props.skill?.path;
  if (path === undefined || revealInFolder === undefined) return;
  try {
    const ok = await revealInFolder(path);
    if (!ok) toast({ mode: 'replace', variant: 'danger', title: t('filePreview.openFailed'), duration: 4_000 });
  } catch {
    toast({ mode: 'replace', variant: 'danger', title: t('filePreview.openFailed'), duration: 4_000 });
  }
}
</script>

<template>
  <Dialog
    v-if="open && skill"
    :open="true"
    :title="skill.name"
    size="md"
    panel-class="ext-dialog skill-detail-dialog"
    :panel-style="{ width: 'min(560px, 100%)' }"
    @close="emit('close')"
  >
    <div class="skill-detail">
      <section class="skill-detail__block">
        <h4 class="skill-detail__label">{{ t('extensions.skills.description') }}</h4>
        <p class="skill-detail__value skill-detail__description">{{ skill.description || t('extensions.skills.noDescription') }}</p>
      </section>

      <div class="skill-detail__grid">
        <section class="skill-detail__block">
          <h4 class="skill-detail__label">{{ t('extensions.skills.scope') }}</h4>
          <p class="skill-detail__value">{{ scopeText }}</p>
        </section>
        <section class="skill-detail__block">
          <h4 class="skill-detail__label">{{ t('extensions.skills.status') }}</h4>
          <p class="skill-detail__value">{{ statusText }}</p>
        </section>
      </div>

      <section v-if="skill.path" class="skill-detail__block">
        <h4 class="skill-detail__label">{{ t('extensions.skills.filePath') }}</h4>
        <div class="skill-detail__path-row">
          <code class="skill-detail__path">{{ skill.path }}</code>
          <IconButton
            v-if="revealInFolder"
            size="sm"
            :label="t('conversation.revealInFolder')"
            :tooltip="t('conversation.revealInFolder')"
            @click="revealPath"
          >
            <Icon name="arrow-up-right" />
          </IconButton>
        </div>
      </section>
    </div>
  </Dialog>
</template>

<style scoped>
.skill-detail {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.skill-detail__block {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.skill-detail__label {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.skill-detail__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.skill-detail__value {
  margin: 0;
  color: var(--color-text-muted);
  font-size: var(--text-base);
  line-height: 20px;
}

.skill-detail__description {
  white-space: pre-wrap;
  word-break: break-word;
}

.skill-detail__path-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 26px;
}

.skill-detail__path {
  flex: 1;
  min-width: 0;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 22px;
  word-break: break-all;
  user-select: text;
}
</style>

<style>
.skill-detail-dialog .ui-dialog__head {
  align-items: center;
  padding: 16px 16px 12px;
}

.skill-detail-dialog .ui-dialog__close {
  width: 24px;
  height: 24px;
  margin-top: 0;
}

.skill-detail-dialog .ui-dialog__body {
  padding: 0 16px 16px;
}
</style>
