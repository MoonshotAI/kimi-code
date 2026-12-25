<script setup lang="ts">
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import type { AppProvider } from '../../core/api';
import { MANAGED_KIMI_CODE_PROVIDER_ID } from '../../core/api';
import { providerModelRows } from '../../core/lib';
import { configStore, warningsStore, authStore } from '../../client/stores';
import { useModelProvider } from '../../client/composables';
import { Badge, Button, Icon, IconButton, Spinner } from '../../ui';
import ProviderBrandIcon from './ProviderBrandIcon.vue';
import SettingsSubpage from './SettingsSubpage.vue';
import { ExpandToggle, SettingsRow, SettingsSection } from './ui';

const COLLAPSED_MODEL_COUNT = 6;

const props = defineProps<{
  provider?: AppProvider;
}>();

const emit = defineEmits<{
  cancel: [];
  login: [];
}>();

const { t } = useI18n();
const { refreshOAuthProviderModels } = useModelProvider();
const { managedProviderStatus, managedUserInfo } = storeToRefs(authStore());
const { config } = storeToRefs(configStore());
const { pushWarning } = warningsStore();

const signedIn = computed(() => managedProviderStatus.value === 'authenticated');
const accountName = computed(() => {
  const info = managedUserInfo.value;
  return info?.nickname || info?.email || '';
});

const models = computed(() =>
  props.provider === undefined
    ? []
    : providerModelRows(props.provider, config.value?.models),
);
const modelsExpanded = ref(false);
const canToggleModels = computed(() => models.value.length > COLLAPSED_MODEL_COUNT);
const visibleModels = computed(() =>
  modelsExpanded.value ? models.value : models.value.slice(0, COLLAPSED_MODEL_COUNT),
);

const refreshing = ref(false);
async function refreshModels(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    const result = await refreshOAuthProviderModels();
    if (result.ok) {
      pushWarning({ severity: 'success', title: t('providers.refreshModelsDone') });
    } else {
      pushWarning({ severity: 'error', title: t('providers.refreshModelsFailed') });
    }
  } finally {
    refreshing.value = false;
  }
}

function formatContext(size: string): string {
  const n = Number(size);
  if (!Number.isFinite(n) || n <= 0) return size;
  if (n >= 1048576) return `${Math.round(n / 1048576)}M`;
  if (n >= 1024) return `${Math.round(n / 1024)}K`;
  return size;
}
</script>

<template>
  <SettingsSubpage
    :parent-title="t('settings.tabs.providers')"
    :title="t('providers.kimiSubscription')"
    @back="emit('cancel')"
  >
    <template #lead>
      <ProviderBrandIcon :id="props.provider?.id ?? MANAGED_KIMI_CODE_PROVIDER_ID" size="sm" />
    </template>
    <template #title-trail>
      <Badge variant="neutral" size="sm">{{ t('providers.managedBuiltin') }}</Badge>
      <Badge v-if="signedIn" variant="neutral" size="sm">{{ t('providers.managedBadge') }}</Badge>
    </template>

    <template v-if="signedIn">
      <SettingsSection>
        <SettingsRow :label="t('providers.managedAccount')">
          <template #trail>
            <span class="mpv-value">{{ accountName }}</span>
          </template>
        </SettingsRow>
        <SettingsRow :label="t('providers.managedAccessMode')">
          <template #trail>
            <span class="mpv-value">{{ t('providers.managedOauth') }}</span>
          </template>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection :title="t('providers.availableModels', { count: models.length })">
        <template #action>
          <IconButton
            size="sm"
            :label="t('providers.refreshModels')"
            :tooltip="t('providers.refreshModels')"
            :disabled="refreshing"
            @click="refreshModels"
          >
            <Spinner v-if="refreshing" size="sm" />
            <Icon v-else name="refresh" size="md" />
          </IconButton>
        </template>
        <div class="mpv-models">
          <div class="mpv-chips">
            <span v-for="m in visibleModels" :key="m.model" class="mpv-chip">
              {{ m.model }}
              <span v-if="formatContext(m.maxContextSize)" class="mpv-chip-ctx">{{ formatContext(m.maxContextSize) }}</span>
            </span>
          </div>
          <ExpandToggle
            v-if="canToggleModels"
            :expanded="modelsExpanded"
            :label="modelsExpanded ? t('providers.collapseModels') : t('providers.expandAllModels')"
            @update:expanded="modelsExpanded = $event"
          />
        </div>
      </SettingsSection>

      <p class="mpv-note">
        <Icon name="info" size="md" />
        {{ t('providers.managedReadonly') }}
      </p>
    </template>

    <SettingsSection v-else>
      <SettingsRow
        variant="two-line"
        :label="t('providers.managedLoginTitle')"
        :description="t('providers.managedLoginHint')"
      >
        <template #trail>
          <Button variant="primary" size="xs" @click="emit('login')">
            {{ t('providers.loginAction') }}
          </Button>
        </template>
      </SettingsRow>
      <SettingsRow :label="t('providers.availableModelsLabel')">
        <template #trail>
          <span class="mpv-value mpv-value-faint">{{ t('providers.loginToSeeModels') }}</span>
        </template>
      </SettingsRow>
    </SettingsSection>
  </SettingsSubpage>
</template>

<style scoped>
.mpv-value {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-muted);
}
.mpv-value-faint { color: var(--color-text-faint); }

.mpv-models {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-3) 0;
}
.mpv-chips { display: flex; flex-wrap: wrap; gap: var(--space-1-5); }
.mpv-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: 24px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--color-fill-1);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  color: var(--color-text-muted);
}
.mpv-chip-ctx { color: var(--color-text-quaternary); }

.mpv-note {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin: var(--space-4) 0 0;
  color: var(--color-text-faint);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
}
</style>
