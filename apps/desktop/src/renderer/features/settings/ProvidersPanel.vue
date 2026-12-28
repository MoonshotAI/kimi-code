<script setup lang="ts">
import { computed, inject, onMounted, onUnmounted, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import type { AppProvider } from '../../core/api';
import { MANAGED_KIMI_CODE_PROVIDER_ID } from '../../core/api';
import { providerDisplayName, providerModelRows, providerRegistryHost } from '../../core/lib';
import { configStore, authStore } from '../../client/stores';
import { useConfirmDialog, useModelProvider, useProviderRegistryActions } from '../../client/composables';
import { showBarToast } from '../../client/client';
import { Badge, Button, Icon, IconButton, Menu, MenuItem, Spinner, Tooltip } from '../../ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import AddProviderPage from './AddProviderPage.vue';
import ManagedProviderView from './ManagedProviderView.vue';
import ProviderForm from './ProviderForm.vue';
import ProviderListRow from './ProviderListRow.vue';
import SettingsPageAction, { SettingsPageActionsKey } from './SettingsPageAction.vue';
import { SettingsSection, StatusLabel } from './ui';

const emit = defineEmits<{
  login: [];
}>();

type PanelView =
  | { kind: 'list' }
  | { kind: 'add' }
  | { kind: 'edit'; provider: AppProvider }
  | { kind: 'managed' };

const { t } = useI18n();
const { providers, loadModels, loadProviders, importCustomRegistry } = useModelProvider();
const { deleteProviderRegistry } = useProviderRegistryActions();
const { confirm } = useConfirmDialog();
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

const manualProviders = computed<AppProvider[]>(() =>
  customProviders.value.filter((p) => p.registry === undefined),
);

interface RegistryGroup {
  id: string;
  url: string;
  host: string;
  providers: AppProvider[];
  excludedCount: number;
  modelCount: number;
}

const registryGroups = computed<RegistryGroup[]>(() => {
  const groups = new Map<string, RegistryGroup>();
  for (const p of customProviders.value) {
    const ref = p.registry;
    if (ref === undefined) continue;
    let group = groups.get(ref.id);
    if (group === undefined) {
      group = {
        id: ref.id,
        url: ref.url,
        host: providerRegistryHost(ref.url),
        providers: [],
        excludedCount: ref.excluded.length,
        modelCount: 0,
      };
      groups.set(ref.id, group);
    }
    group.providers.push(p);
    group.modelCount += modelCountFor(p);
  }
  return [...groups.values()].toSorted((a, b) => a.host.localeCompare(b.host));
});

const showCustomSection = computed(
  () => manualProviders.value.length > 0 || registryGroups.value.length === 0,
);

const groupMenuRef = ref<InstanceType<typeof Menu> | null>(null);
const groupMenuId = ref('');
const { open: groupMenuOpen, menuStyle: groupMenuStyle, showAnchored: showGroupMenu, close: closeGroupMenu } =
  useAnchoredMenu(groupMenuRef);
const menuGroup = computed(() => registryGroups.value.find((g) => g.id === groupMenuId.value));
const groupBusyId = ref('');

async function toggleGroupMenu(group: RegistryGroup, event: MouseEvent): Promise<void> {
  if (groupMenuOpen.value && groupMenuId.value === group.id) {
    closeGroupMenu();
    return;
  }
  groupMenuId.value = group.id;
  await showGroupMenu(event, 'right');
}

async function restoreGroup(group: RegistryGroup): Promise<void> {
  closeGroupMenu();
  if (groupBusyId.value !== '') return;
  const count = group.excludedCount;
  groupBusyId.value = group.id;
  try {
    const result = await importCustomRegistry({ url: group.url });
    if (typeof result === 'string') {
      showBarToast({ tone: 'danger', title: result });
      return;
    }
    showBarToast({ tone: 'success', title: t('providers.registry.restored', { count }, count) });
  } finally {
    groupBusyId.value = '';
  }
}

async function removeGroup(group: RegistryGroup): Promise<void> {
  closeGroupMenu();
  if (groupBusyId.value !== '') return;
  const ok = await confirm({
    title: t('providers.registry.remove'),
    message: t('providers.registry.removeConfirm', {
      host: group.host,
      count: group.providers.length,
      models: group.modelCount,
    }),
    confirmLabel: t('providers.registry.removeConfirmYes'),
    variant: 'danger',
  });
  if (!ok) return;
  groupBusyId.value = group.id;
  try {
    if (!(await deleteProviderRegistry(group.id))) return;
    showBarToast({ tone: 'success', title: t('providers.registry.removed', { host: group.host }) });
  } finally {
    groupBusyId.value = '';
  }
}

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
  closeGroupMenu();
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
        <Button variant="secondary" icon="plus" @click="navigate({ kind: 'add' })">
          {{ t('providers.addProvider') }}
        </Button>
      </SettingsPageAction>
      <div v-else class="pp-head">
        <h3 class="pp-title">{{ t('settings.tabs.providers') }}</h3>
        <Button variant="secondary" icon="plus" @click="navigate({ kind: 'add' })">
          {{ t('providers.addProvider') }}
        </Button>
      </div>

      <div v-if="loading" class="pp-loading">
        <Spinner size="xs" />
        <span>{{ t('providers.loading') }}</span>
      </div>

      <template v-else>
        <SettingsSection :title="t('providers.groupManaged')">
          <ProviderListRow
            :icon-id="MANAGED_KIMI_CODE_PROVIDER_ID"
            :name="t('providers.kimiSubscription')"
            :model-count="signedIn ? managedModelCount : undefined"
            @open="onManagedRow"
          >
            <template #badges>
              <Badge size="sm">{{ t('providers.managedBuiltin') }}</Badge>
              <Badge v-if="signedIn" size="sm">{{ t('providers.managedBadge') }}</Badge>
            </template>
            <template v-if="!signedIn" #trail>
              <Button variant="secondary" size="xs" @click.stop="emit('login')">
                {{ t('providers.loginAction') }}
              </Button>
            </template>
          </ProviderListRow>
        </SettingsSection>

        <SettingsSection v-if="showCustomSection" :title="t('providers.groupCustom')">
          <div v-if="manualProviders.length === 0" class="pp-empty">
            <div class="pp-empty-title">{{ t('providers.emptyCustom') }}</div>
            <div class="pp-empty-hint">{{ t('providers.emptyCustomHint') }}</div>
          </div>
          <ProviderListRow
            v-for="p in manualProviders"
            :key="p.id"
            :icon-id="p.id"
            :base-url="p.baseUrl"
            :name="providerDisplayName(p.id, t, [p])"
            :model-count="p.hasApiKey ? modelCountFor(p) : undefined"
            :flash="flashId === p.id"
            @open="navigate({ kind: 'edit', provider: p })"
          >
            <template #badges>
              <Badge size="sm">{{ p.type }}</Badge>
              <StatusLabel v-if="!p.hasApiKey" status="pending" :label="t('providers.pendingConfig')" />
            </template>
          </ProviderListRow>
        </SettingsSection>

        <section v-for="group in registryGroups" :key="group.id" class="pp-source">
          <header class="pp-source-head">
            <Tooltip :text="group.url">
              <span class="pp-source-host" tabindex="0">{{ group.host }}</span>
            </Tooltip>
            <Badge size="sm">{{ t('providers.registry.tag') }}</Badge>
            <span class="pp-source-spacer" />
            <IconButton
              size="sm"
              class="pp-source-more"
              :class="{ open: groupMenuOpen && groupMenuId === group.id }"
              :label="t('providers.registry.more')"
              :tooltip="t('providers.registry.more')"
              aria-haspopup="menu"
              :aria-expanded="groupMenuOpen && groupMenuId === group.id"
              :disabled="groupBusyId === group.id"
              @click.stop="toggleGroupMenu(group, $event)"
            >
              <Icon name="dots-horizontal" />
            </IconButton>
          </header>
          <div class="pp-source-list">
            <ProviderListRow
              v-for="p in group.providers"
              :key="p.id"
              :icon-id="p.id"
              :base-url="p.baseUrl"
              :name="providerDisplayName(p.id, t, [p])"
              :model-count="p.hasApiKey ? modelCountFor(p) : undefined"
              :flash="flashId === p.id"
              @open="navigate({ kind: 'edit', provider: p })"
            >
              <template #badges>
                <Badge size="sm">{{ p.type }}</Badge>
                <StatusLabel v-if="!p.hasApiKey" status="pending" :label="t('providers.pendingConfig')" />
              </template>
            </ProviderListRow>
          </div>
        </section>

        <Transition name="ui-menu-pop">
          <Menu
            v-if="groupMenuOpen && menuGroup"
            ref="groupMenuRef"
            class="ui-menu-floating pp-source-menu"
            :style="groupMenuStyle"
            @click.stop
          >
            <MenuItem v-if="menuGroup.excludedCount > 0" @click="restoreGroup(menuGroup)">
              <Icon name="undo" size="sm" />{{ t('providers.registry.restoreDeleted', { count: menuGroup.excludedCount }, menuGroup.excludedCount) }}
            </MenuItem>
            <MenuItem danger @click="removeGroup(menuGroup)">
              <Icon name="trash" size="sm" />{{ t('providers.registry.remove') }}
            </MenuItem>
          </Menu>
        </Transition>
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

.pp-loading {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-6) 0;
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text-faint);
}

.pp-empty {
  padding: var(--space-8) var(--space-4);
  text-align: center;
}
.pp-empty-title {
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: var(--leading-settings-body);
  color: var(--color-text-muted);
}
.pp-empty-hint {
  margin-top: var(--space-1);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-settings-caption);
  color: var(--color-text-faint);
}

.pp-source {
  display: flex;
  flex-direction: column;
  margin-top: var(--space-6);
  font-family: var(--font-ui);
}
.pp-source-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: calc(44px * var(--ui-density));
  padding-bottom: calc(18px * var(--ui-density));
  box-sizing: border-box;
}
.pp-source-host {
  max-width: 560px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-lg);
  font-weight: var(--weight-medium);
  line-height: var(--space-6);
  color: var(--color-text);
}
.pp-source-spacer {
  flex: 1;
  min-width: 0;
}
.pp-source-more.open {
  background: var(--color-selected);
}
.pp-source-list > :deep(* + *) {
  border-top: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent);
}
.pp-source-menu {
  width: calc(240px * var(--ui-density));
}
</style>
