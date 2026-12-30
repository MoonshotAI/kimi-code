<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppConfig, AppConfigPatch, AppModel, SecondaryModelConfigPatch } from '../../../api/types';
import {
  runningSendModeOptions,
  useActivityRunFolding,
  useInlineSlashTrigger,
  usePasteImageAutoMention,
  useRunningSendMode,
  useTurnFolding,
  type RunningSendMode,
  type SettingsHighlightKey,
} from '../../../client';
import { modelsStore } from '../../../client/stores';
import { groupModelsByProvider, providerDisplayName } from '../../../core/lib';
import { track } from '../../../lib/track';
import { SegmentedControl, Switch } from '../../../ui';
import GlobalAgentsMdSetting from '../GlobalAgentsMdSetting.vue';
import SecondaryModelSettings from '../SecondaryModelSettings.vue';
import { SettingsRow, SettingsSection } from '../ui';

const props = defineProps<{
  config?: AppConfig | null;
  models?: AppModel[];
  highlightedSetting: SettingsHighlightKey | null;
}>();

const emit = defineEmits<{
  updateConfig: [patch: AppConfigPatch];
}>();

const { t } = useI18n();
const providerCatalog = modelsStore();

const { turnFolding, setTurnFolding } = useTurnFolding();
const { activityRunFolding, setActivityRunFolding } = useActivityRunFolding();
const { pasteImageAutoMention, setPasteImageAutoMention } = usePasteImageAutoMention();
const { inlineSlashTrigger, setInlineSlashTrigger } = useInlineSlashTrigger();
const { runningSendMode, setRunningSendMode } = useRunningSendMode();

function onRunningSendModeChange(mode: RunningSendMode): void {
  setRunningSendMode(mode);
  track('settings_changed', { key: 'running-send-mode', value: mode, source_panel: 'settings' });
}

const runningSendOptions = computed(() => runningSendModeOptions(t));
const runningSendRowRef = ref<HTMLElement | null>(null);

function scrollToRunningSendMode(options: ScrollIntoViewOptions): void {
  runningSendRowRef.value?.scrollIntoView?.(options);
}

type ModelOption = { id: string; label: string; provider: string };

const modelOptions = computed<ModelOption[]>(() => {
  const byId = new Map<string, ModelOption>();
  for (const model of props.models ?? []) {
    byId.set(model.id, {
      id: model.id,
      label: model.displayName ?? model.model ?? model.id,
      provider: model.provider,
    });
  }
  for (const [id, raw] of Object.entries(props.config?.models ?? {})) {
    if (byId.has(id)) continue;
    const provider = extractConfigModelProvider(raw);
    byId.set(id, {
      id,
      label: formatConfigModelLabel(id, raw, provider),
      provider: provider ?? id,
    });
  }
  return Array.from(byId.values());
});

const modelGroups = computed(() =>
  groupModelsByProvider(modelOptions.value, t, providerCatalog.providers),
);

function extractConfigModelProvider(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const source = raw as Record<string, unknown>;
  const provider = typeof source['provider'] === 'string' ? source['provider'] : undefined;
  return provider;
}

function formatConfigModelLabel(id: string, raw: unknown, provider?: string): string {
  if (!raw || typeof raw !== 'object') return id;
  const source = raw as Record<string, unknown>;
  const model = typeof source['model'] === 'string' ? source['model'] : undefined;
  const resolvedProvider = provider ?? extractConfigModelProvider(raw);
  if (model && resolvedProvider) return `${id} (${providerDisplayName(resolvedProvider, t, providerCatalog.providers)}/${model})`;
  if (model) return `${id} (${model})`;
  return id;
}

const modelInfoById = computed(() =>
  Object.fromEntries((props.models ?? []).map((model) => [model.id, model])),
);

function updateSecondaryModel(patch: SecondaryModelConfigPatch | null): void {
  emit('updateConfig', { secondaryModel: patch });
}

function toggleAutoSessionTitle(): void {
  const enabled = props.config?.autoSessionTitle !== false;
  emit('updateConfig', { autoSessionTitle: !enabled } as Partial<AppConfig>);
}

function togglePromptPrediction(): void {
  const enabled = props.config?.promptPrediction?.enabled !== false;
  emit('updateConfig', { promptPrediction: { enabled: !enabled } });
}

const globalAgentsMdSettingRef = ref<InstanceType<typeof GlobalAgentsMdSetting> | null>(null);
const globalAgentsMdOpen = ref(false);

async function confirmDiscard(): Promise<boolean> {
  if (globalAgentsMdOpen.value && !(await globalAgentsMdSettingRef.value?.confirmDiscard())) return false;
  return true;
}

function reset(): void {
  globalAgentsMdSettingRef.value?.reset();
}

defineExpose({ confirmDiscard, reset, scrollToRunningSendMode });
</script>

<template>
  <section class="panel">
    <GlobalAgentsMdSetting ref="globalAgentsMdSettingRef" @open-change="globalAgentsMdOpen = $event" />

    <div v-show="!globalAgentsMdOpen" class="agent-sections">
      <div v-if="config" class="agent-secondary-model">
        <SecondaryModelSettings
          :config="config.secondaryModel"
          :groups="modelGroups"
          :model-info-by-id="modelInfoById"
          @update="updateSecondaryModel"
        />
      </div>

      <SettingsSection :title="t('settings.composerSection')">
        <div
          ref="runningSendRowRef"
          class="agent-highlight-row"
          :class="{ 'is-highlighted': highlightedSetting === 'running-send-mode' }"
          :data-setting-highlighted="highlightedSetting === 'running-send-mode' ? 'true' : undefined"
        >
          <SettingsRow
            lines="two"
            :label="t('settings.runningSendMode')"
            :description="t('settings.runningSendModeHint')"
          >
            <template #trail>
              <SegmentedControl
                size="sm"
                :model-value="runningSendMode"
                :options="runningSendOptions"
                :aria-label="t('settings.runningSendMode')"
                @update:model-value="onRunningSendModeChange($event as RunningSendMode)"
              />
            </template>
          </SettingsRow>
        </div>
        <SettingsRow
          lines="two"
          :label="t('settings.pasteImageAutoMention')"
          :description="t('settings.pasteImageAutoMentionHint')"
        >
          <template #trail>
            <Switch
              :model-value="pasteImageAutoMention"
              :label="t('settings.pasteImageAutoMention')"
              @update:model-value="setPasteImageAutoMention"
            />
          </template>
        </SettingsRow>
        <SettingsRow
          lines="two"
          :label="t('settings.inlineSlashTrigger')"
          :description="t('settings.inlineSlashTriggerHint')"
        >
          <template #trail>
            <Switch
              :model-value="inlineSlashTrigger"
              :label="t('settings.inlineSlashTrigger')"
              @update:model-value="setInlineSlashTrigger"
            />
          </template>
        </SettingsRow>
        <SettingsRow
          lines="two"
          :label="t('settings.promptPrediction')"
          :description="t('settings.promptPredictionHint')"
        >
          <template #trail>
            <Switch
              :model-value="config?.promptPrediction?.enabled !== false"
              :label="t('settings.promptPrediction')"
              @update:model-value="togglePromptPrediction"
            />
          </template>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection :title="t('settings.messageFolding')">
        <SettingsRow
          lines="two"
          :label="t('settings.turnFolding')"
          :description="t('settings.turnFoldingHint')"
        >
          <template #trail>
            <Switch
              :model-value="turnFolding"
              :label="t('settings.turnFolding')"
              @update:model-value="setTurnFolding"
            />
          </template>
        </SettingsRow>
        <SettingsRow
          lines="two"
          :label="t('settings.activityRunFolding')"
          :description="t('settings.activityRunFoldingHint')"
        >
          <template #trail>
            <Switch
              :model-value="activityRunFolding"
              :label="t('settings.activityRunFolding')"
              @update:model-value="setActivityRunFolding"
            />
          </template>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection :title="t('settings.sessionTitleSection')">
        <SettingsRow
          lines="two"
          :label="t('settings.autoSessionTitle')"
          :description="t('settings.autoSessionTitleHint')"
        >
          <template #trail>
            <Switch
              :model-value="config?.autoSessionTitle !== false"
              :label="t('settings.autoSessionTitle')"
              @update:model-value="toggleAutoSessionTitle"
            />
          </template>
        </SettingsRow>
      </SettingsSection>
    </div>
  </section>
</template>

<style scoped>
.agent-sections {
  margin-top: var(--space-6);
}
.agent-sections > * + * {
  margin-top: calc(var(--space-6) + var(--space-1));
}
.agent-highlight-row {
  border-radius: var(--radius-md);
  transition:
    background-color var(--duration-slow) var(--ease-out),
    box-shadow var(--duration-slow) var(--ease-out);
}
.agent-highlight-row.is-highlighted {
  position: relative;
  z-index: 1;
  background-color: var(--color-accent-soft);
  box-shadow: inset 0 0 0 1.5px var(--color-accent-bd);
  animation: ui-row-highlight var(--duration-flash) var(--ease-out);
}
@media (prefers-reduced-motion: reduce) {
  .agent-highlight-row { transition: none; }
  .agent-highlight-row.is-highlighted { animation: none; }
}

</style>
