<script setup lang="ts">
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import type { AppProvider } from '../../core/api';
import { MANAGED_KIMI_CODE_PROVIDER_ID } from '../../core/api';
import { providerModelRows } from '../../core/lib';
import { showBarToast } from '../../client/client';
import { configStore, authStore } from '../../client/stores';
import { useModelProvider } from '../../client/composables';
import { Badge, Button, Icon, IconButton, Spinner } from '../../ui';
import ProviderBrandIcon from './ProviderBrandIcon.vue';
import SettingsSubpage from './SettingsSubpage.vue';
import { formatModelContext, ModelChip, SettingsRow, SettingsSection } from './ui';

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

const refreshing = ref(false);
async function refreshModels(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    const result = await refreshOAuthProviderModels();
    if (result.ok) {
      showBarToast({ tone: 'success', title: t('providers.refreshModelsDone') });
    } else {
      showBarToast({ tone: 'danger', title: t('providers.refreshModelsFailed') });
    }
  } finally {
    refreshing.value = false;
  }
}
</script>

<template>
  <SettingsSubpage
    :parent-title="t('settings.tabs.providers')"
    :title="t('providers.kimiSubscription')"
    :description="signedIn ? t('providers.managedReadonly') : undefined"
    @back="emit('cancel')"
  >
    <template #lead>
      <ProviderBrandIcon :id="props.provider?.id ?? MANAGED_KIMI_CODE_PROVIDER_ID" size="sm" />
    </template>
    <template #title-trail>
      <Badge size="sm">{{ t('providers.managedBuiltin') }}</Badge>
      <Badge v-if="signedIn" size="sm">{{ t('providers.managedBadge') }}</Badge>
    </template>

    <SettingsSection v-if="signedIn">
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
      <div class="mpv-models">
        <div class="mpv-models-head">
          <span class="mpv-models-title">{{ t('providers.availableModels', { count: models.length }) }}</span>
          <IconButton
            size="sm"
            :label="t('providers.refreshModels')"
            :tooltip="t('providers.refreshModels')"
            :disabled="refreshing"
            @click="refreshModels"
          >
            <Spinner v-if="refreshing" size="xs" />
            <Icon v-else name="refresh" size="md" />
          </IconButton>
        </div>
        <div class="mpv-chips">
          <ModelChip
            v-for="m in models"
            :key="m.model"
            :name="m.model"
            :context="formatModelContext(m.maxContextSize) || undefined"
          />
        </div>
      </div>
    </SettingsSection>

    <SettingsSection v-else>
      <SettingsRow
        lines="two"
        :label="t('providers.managedLoginTitle')"
        :description="t('providers.managedLoginHint')"
      >
        <template #trail>
          <Button variant="primary" @click="emit('login')">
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
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text-muted);
}
.mpv-value-faint { color: var(--color-text-faint); }

.mpv-models {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  padding: 11px 0 var(--space-3);
}
.mpv-models-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
  min-height: 20px;
}
.mpv-models-title {
  flex: 1;
  min-width: 0;
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text);
}
.mpv-models-head :deep(.ui-icon-button--sm svg) {
  width: 16px;
  height: 16px;
}
.mpv-chips { display: flex; flex-wrap: wrap; gap: var(--space-1-5); }
</style>
