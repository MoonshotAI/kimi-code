<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import type { AppProvider } from '../../core/api';
import { MANAGED_KIMI_CODE_PROVIDER_ID } from '../../core/api';
import { providerDisplayName, providerModelRows, providerRegistryHost } from '../../core/lib';
import { configStore, authStore } from '../../client/stores';
import { useModelProvider } from '../../client/composables';
import { Badge, Button, Icon } from '../../ui';
import AddProviderPage from './AddProviderPage.vue';
import ManagedProviderView from './ManagedProviderView.vue';
import ProviderBrandIcon from './ProviderBrandIcon.vue';
import ProviderForm from './ProviderForm.vue';
import SettingsPageAction, { SettingsPageActionsKey } from './SettingsPageAction.vue';
import { ListSectionSkeleton, SettingsRow, SettingsSection } from './ui';

const emit = defineEmits<{
  login: [];
}>();

type PanelView =
  | { kind: 'list' }
  | { kind: 'add' }
  | { kind: 'edit'; provider: AppProvider }
  | { kind: 'managed' };

const { t } = useI18n();
const { providers, loadModels, loadProviders } = useModelProvider();
const { managedProviderStatus } = storeToRefs(authStore());
const { config } = storeToRefs(configStore());
const { loadConfig } = configStore();

const hasPageActionHost = inject(SettingsPageActionsKey, null) !== null;

const loading = ref(true);
const view = ref<PanelView>({ kind: 'list' });

const flashId = ref('');
let flashTimer = 0;

const customProviders = computed<AppProvider[]>(() =>
  [...providers.value]
    .filter((p) => p.id !== MANAGED_KIMI_CODE_PROVIDER_ID)
    .sort((a, b) => a.id.localeCompare(b.id)),
);

const managedProvider = computed<AppProvider | undefined>(() =>
  providers.value.find((p) => p.id === MANAGED_KIMI_CODE_PROVIDER_ID),
);

const signedIn = computed(() => managedProviderStatus.value === 'authenticated');

const managedModelCount = computed(() => {
  const p = managedProvider.value;
  return p === undefined ? 0 : providerModelRows(p, config.value?.models).length;
});

const editingProvider = computed(() => {
  if (view.value.kind !== 'edit') return undefined;
  const id = view.value.provider.id;
  return providers.value.find((p) => p.id === id) ?? view.value.provider;
});

function modelCountFor(p: AppProvider): number {
  return providerModelRows(p, config.value?.models).length;
}

onMounted(async () => {
  loading.value = true;
  try {
    await Promise.all([loadProviders(), loadModels(), loadConfig()]);
  } finally {
    loading.value = false;
  }
});

onUnmounted(() => {
  window.clearTimeout(flashTimer);
});

function navigate(next: PanelView): void {
  view.value = next;
}

function backToList(): void {
  navigate({ kind: 'list' });
}

function flashRow(id: string): void {
  flashId.value = id;
  window.clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    flashId.value = '';
  }, 1200);
}

function onAdded(id: string): void {
  view.value = { kind: 'list' };
  flashRow(id);
}

function onDeleted(): void {
  view.value = { kind: 'list' };
}

function onManagedRow(): void {
  if (signedIn.value) navigate({ kind: 'managed' });
  else emit('login');
}
</script>

<template>
  <section class="pp">
    <template v-if="view.kind === 'list'">
      <SettingsPageAction v-if="hasPageActionHost">
        <Button variant="primary" icon="plus" @click="navigate({ kind: 'add' })">
          {{ t('providers.addProvider') }}
        </Button>
      </SettingsPageAction>
      <div v-else class="pp-head">
        <h3 class="pp-title">{{ t('settings.tabs.providers') }}</h3>
        <Button variant="primary" size="xs" icon="plus" @click="navigate({ kind: 'add' })">
          {{ t('providers.addProvider') }}
        </Button>
      </div>

      <ListSectionSkeleton v-if="loading" :rows="3" />

      <template v-else>
        <SettingsSection :title="t('providers.groupManaged')">
          <SettingsRow class="pp-row" interactive @click="onManagedRow">
            <template #lead>
              <ProviderBrandIcon :id="MANAGED_KIMI_CODE_PROVIDER_ID" size="sm" />
            </template>
            <span class="pp-name">
              <span class="pp-id">{{ t('providers.kimiSubscription') }}</span>
              <Badge variant="neutral" size="sm">{{ t('providers.managedBuiltin') }}</Badge>
              <Badge v-if="signedIn" variant="neutral" size="sm">{{ t('providers.managedBadge') }}</Badge>
            </span>
            <template #trail>
              <template v-if="signedIn">
                <span class="pp-count">{{ t('providers.modelCount', { count: managedModelCount }) }}</span>
                <Icon name="chevron-right" size="sm" class="pp-chev" />
              </template>
              <span v-else class="pp-login-tag">{{ t('providers.loginAction') }}</span>
            </template>
          </SettingsRow>
        </SettingsSection>

        <SettingsSection :title="t('providers.groupCustom')">
          <div v-if="customProviders.length === 0" class="pp-empty">
            <div class="pp-empty-title">{{ t('providers.emptyCustom') }}</div>
            <div class="pp-empty-hint">{{ t('providers.emptyCustomHint') }}</div>
          </div>
          <SettingsRow
            v-for="p in customProviders"
            :key="p.id"
            class="pp-row"
            :class="{ flash: flashId === p.id }"
            interactive
            @click="navigate({ kind: 'edit', provider: p })"
          >
            <template #lead>
              <ProviderBrandIcon :id="p.id" size="sm" />
            </template>
            <span class="pp-name">
              <span class="pp-id">{{ providerDisplayName(p.id, t, [p]) }}</span>
              <Badge variant="neutral" size="sm">{{ p.type }}</Badge>
              <Badge v-if="p.registry !== undefined" variant="neutral" size="sm">
                {{ t('providers.registry.badge', { host: providerRegistryHost(p.registry.url) }) }}
              </Badge>
            </span>
            <template #trail>
              <span v-if="p.hasApiKey" class="pp-count">
                {{ t('providers.modelCount', { count: modelCountFor(p) }) }}
              </span>
              <span v-else class="pp-pending">{{ t('providers.pendingConfig') }}</span>
              <Icon name="chevron-right" size="sm" class="pp-chev" />
            </template>
          </SettingsRow>
        </SettingsSection>
      </template>
    </template>

    <AddProviderPage
      v-else-if="view.kind === 'add'"
      @added="onAdded"
      @cancel="backToList"
    />

    <ProviderForm
      v-else-if="view.kind === 'edit' && editingProvider !== undefined"
      mode="edit"
      :provider="editingProvider"
      @saved="onAdded"
      @deleted="onDeleted"
      @cancel="backToList"
    />

    <ManagedProviderView
      v-else-if="view.kind === 'managed'"
      :provider="managedProvider"
      @cancel="backToList"
      @login="emit('login')"
    />
  </section>
</template>

<style scoped>
.pp { display: flex; flex-direction: column; }
.pp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: var(--space-8);
  margin-bottom: var(--space-6);
}
.pp-title {
  margin: 0;
  font-family: var(--font-ui);
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: var(--space-6);
  color: var(--color-text);
}

.pp-row {
  min-height: 52px;
  padding: var(--space-3) 0;
}
.pp-row :deep(.settings-row__main) {
  gap: var(--space-3);
}
.pp-row :deep(.settings-row__trail) {
  gap: var(--space-3);
}
.pp-name {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.pp-id {
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-count {
  flex: none;
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text-muted);
  white-space: nowrap;
}
.pp-pending {
  flex: none;
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-muted);
  white-space: nowrap;
}
.pp-chev {
  flex: none;
  color: var(--color-text-faint);
}

.pp-login-tag {
  flex: none;
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-md);
  background: var(--color-text);
  color: var(--color-bg);
  font-size: var(--text-xs);
  font-weight: var(--weight-medium);
}

.pp-empty {
  padding: var(--space-6) 0;
  text-align: center;
}
.pp-empty-title {
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text-muted);
}
.pp-empty-hint {
  margin-top: var(--space-1);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}

.pp-row.flash { animation: ui-row-flash var(--duration-flash) var(--ease-out); }
</style>
