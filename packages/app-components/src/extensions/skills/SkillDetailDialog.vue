<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Dialog, Icon, IconButton } from '@moonshot-ai/app-ui';
import type { AppSkillEntry } from '@moonshot-ai/app-core/api';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { OpenWithDefaultAppKey } from '@moonshot-ai/app-client/contracts';
import { toast } from '@moonshot-ai/app-client/client';

const props = defineProps<{
  open: boolean;
  skill: AppSkillEntry | null;
  projectName?: string;
  projectFolder?: string;
  pluginDisabled?: boolean;
}>();

const emit = defineEmits<{ close: [] }>();

const { t } = useI18n();
const openWithDefaultApp = inject(OpenWithDefaultAppKey, undefined);
const copied = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

const scopeText = computed(() => {
  const skill = props.skill;
  if (skill === null) return '';
  if (skill.source === 'builtin') return t('extensions.skills.scopeBuiltin');
  if (skill.source === 'plugin') {
    return t('extensions.skills.scopePlugin', { name: skill.plugin?.name ?? '' });
  }
  if (skill.scope === 'project') {
    const project = props.projectName ?? '';
    const folder = props.projectFolder ?? '';
    if (project !== '' && folder !== '' && project !== folder) {
      return t('extensions.skills.scopeProjectFolder', { project, folder });
    }
    return t('extensions.skills.scopeProject', { name: folder || project || skill.projectDir || '' });
  }
  return t('extensions.skills.scopeGlobal');
});

const statusText = computed(() => {
  if (props.skill === null) return '';
  if (props.pluginDisabled === true || !props.skill.enabled) return t('extensions.skills.disabled');
  return t('extensions.skills.enabled');
});

async function openFile(): Promise<void> {
  const path = props.skill?.path;
  if (path === undefined || openWithDefaultApp === undefined) return;
  try {
    const ok = await openWithDefaultApp(path);
    if (!ok) toast({ mode: 'replace', variant: 'danger', title: t('filePreview.openFailed'), duration: 4_000 });
  } catch {
    toast({ mode: 'replace', variant: 'danger', title: t('filePreview.openFailed'), duration: 4_000 });
  }
}

async function copyPath(): Promise<void> {
  const path = props.skill?.path;
  if (path === undefined) return;
  const ok = await copyTextToClipboard(path);
  if (!ok) return;
  copied.value = true;
  if (copiedTimer !== undefined) clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => {
    copied.value = false;
  }, 1_500);
}
</script>

<template>
  <Dialog
    v-if="open && skill"
    :open="true"
    :title="skill.name"
    size="md"
    :panel-style="{ width: 'min(560px, 100%)' }"
    @close="emit('close')"
  >
    <div class="skill-detail">
      <section class="skill-detail__block">
        <h4 class="skill-detail__label">{{ t('extensions.skills.description') }}</h4>
        <p class="skill-detail__description">{{ skill.description || t('extensions.skills.noDescription') }}</p>
      </section>

      <div class="skill-detail__grid">
        <section class="skill-detail__block">
          <h4 class="skill-detail__label">{{ t('extensions.skills.scope') }}</h4>
          <p class="skill-detail__value">{{ scopeText }}</p>
        </section>
        <section class="skill-detail__block">
          <h4 class="skill-detail__label">{{ t('extensions.skills.status') }}</h4>
          <p class="skill-detail__value" :class="{ 'skill-detail__value--muted': pluginDisabled || !skill.enabled }">
            {{ statusText }}
          </p>
        </section>
      </div>

      <section v-if="skill.path" class="skill-detail__block">
        <h4 class="skill-detail__label">{{ t('extensions.skills.filePath') }}</h4>
        <div class="skill-detail__path-row">
          <code class="skill-detail__path">{{ skill.path }}</code>
          <div class="skill-detail__path-actions">
            <IconButton
              size="sm"
              :label="copied ? t('filePreview.copied') : t('filePreview.copyPath')"
              :tooltip="copied ? t('filePreview.copied') : t('filePreview.copyPath')"
              @click="copyPath"
            >
              <Icon :name="copied ? 'check' : 'copy'" size="sm" />
            </IconButton>
            <IconButton
              v-if="openWithDefaultApp"
              size="sm"
              :label="t('mediaPreview.openDefault')"
              :tooltip="t('mediaPreview.openDefault')"
              @click="openFile"
            >
              <Icon name="external-link" size="sm" />
            </IconButton>
          </div>
        </div>
      </section>
    </div>
  </Dialog>
</template>

<style scoped>
.skill-detail {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.skill-detail__block {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.skill-detail__label {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
}

.skill-detail__description {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
  white-space: pre-wrap;
  word-break: break-word;
}

.skill-detail__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
}

.skill-detail__value {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
}

.skill-detail__value--muted {
  color: var(--color-text-muted);
}

.skill-detail__path-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 26px;
}

.skill-detail__path {
  flex: 1;
  min-width: 0;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  line-height: 18px;
  word-break: break-all;
  user-select: text;
}

.skill-detail__path-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
</style>
