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

    <div v-show="!globalAgentsMdOpen">
    <SecondaryModelSettings
      v-if="config"
      :config="config.secondaryModel"
      :groups="modelGroups"
      :model-info-by-id="modelInfoById"
      @update="updateSecondaryModel"
    />

    <section class="sec">
      <h3 class="sec-title">{{ t('settings.composerSection') }}</h3>
      <div class="settings-group">
      <div
        ref="runningSendRowRef"
        class="row"
        :class="{ 'row-highlighted': highlightedSetting === 'running-send-mode' }"
        :data-setting-highlighted="highlightedSetting === 'running-send-mode' ? 'true' : undefined"
      >
        <span class="rlabel">
          {{ t('settings.runningSendMode') }}
          <span class="hint">{{ t('settings.runningSendModeHint') }}</span>
        </span>
        <SegmentedControl
          :model-value="runningSendMode"
          :options="runningSendOptions"
          :aria-label="t('settings.runningSendMode')"
          @update:model-value="onRunningSendModeChange($event as RunningSendMode)"
        />
      </div>
      <label class="row">
        <span class="rlabel">
          {{ t('settings.pasteImageAutoMention') }}
          <span class="hint">{{ t('settings.pasteImageAutoMentionHint') }}</span>
        </span>
        <Switch
          :model-value="pasteImageAutoMention"
          :label="t('settings.pasteImageAutoMention')"
          @update:model-value="setPasteImageAutoMention"
        />
      </label>
      <label class="row">
        <span class="rlabel">
          {{ t('settings.inlineSlashTrigger') }}
          <span class="hint">{{ t('settings.inlineSlashTriggerHint') }}</span>
        </span>
        <Switch
          :model-value="inlineSlashTrigger"
          :label="t('settings.inlineSlashTrigger')"
          @update:model-value="setInlineSlashTrigger"
        />
      </label>
      </div>
    </section>

    <!-- 消息折叠：两个独立开关，各管一个折叠层级。消息自动折叠默认关（回合
         工作过程始终平铺，不出现折叠行）；工具调用汇总默认开（现状，
         结束后折回摘要行）。 -->
    <section class="sec">
      <h3 class="sec-title">{{ t('settings.messageFolding') }}</h3>
      <div class="settings-group">
      <label class="row">
        <span class="rlabel">
          {{ t('settings.turnFolding') }}
          <span class="hint">{{ t('settings.turnFoldingHint') }}</span>
        </span>
        <Switch
          :model-value="turnFolding"
          :label="t('settings.turnFolding')"
          @update:model-value="setTurnFolding"
        />
      </label>
      <label class="row">
        <span class="rlabel">
          {{ t('settings.activityRunFolding') }}
          <span class="hint">{{ t('settings.activityRunFoldingHint') }}</span>
        </span>
        <Switch
          :model-value="activityRunFolding"
          :label="t('settings.activityRunFolding')"
          @update:model-value="setActivityRunFolding"
        />
      </label>
      </div>
    </section>

    <section class="sec">
      <h3 class="sec-title">{{ t('settings.sessionTitleSection') }}</h3>
      <div class="settings-group">
      <label class="row">
        <span class="rlabel">
          {{ t('settings.autoSessionTitle') }}
          <span class="hint">{{ t('settings.autoSessionTitleHint') }}</span>
        </span>
        <Switch
          :model-value="config?.autoSessionTitle !== false"
          :label="t('settings.autoSessionTitle')"
          @update:model-value="toggleAutoSessionTitle"
        />
      </label>
      </div>
    </section>
    </div>
  </section>
</template>

<style scoped src="../settings-common.css"></style>

<style scoped>
.sec { padding: var(--space-4) 0; }
.hint { font-family: var(--font-ui); font-size: var(--text-xs); line-height: var(--leading-normal); color: var(--color-text-faint); }

@media (max-width: 640px) {
  .row {
    align-items: flex-start;
    flex-direction: column;
  }
  .settings-group { margin-inline: 0; }
}
</style>
