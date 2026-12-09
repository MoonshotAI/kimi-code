<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppDevice, AppDeviceUpgradeStatus } from '@moonshot-ai/app-core/api';
import { deviceDisplayName, deviceDisplayState, providerDisplayName } from '@moonshot-ai/app-core/lib';
import { deviceDefinition, devicesStore, modelsStore, type DeviceProviderCopy } from '@moonshot-ai/app-client/stores';
import { Button, Icon, Menu, MenuItem, Tooltip } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import { useDeviceFailureText } from '../composables/useDeviceFailureText';
import { useSshDeviceRemoval } from '../composables/useSshDeviceRemoval';
import DeviceRow from './DeviceRow.vue';
import DeviceTestResult from './DeviceTestResult.vue';

const props = defineProps<{
  device: AppDevice;
  expanded: boolean;
  flash: boolean;
  createProject?: (deviceId: string) => void;
}>();

const emit = defineEmits<{
  toggle: [];
  edit: [];
  error: [message: string];
}>();

const COPY_FEEDBACK_MS = 4000;

const { locale, t } = useI18n();
const store = devicesStore();
const providerCatalog = modelsStore();
const failureText = useDeviceFailureText();
const removeDevice = useSshDeviceRemoval();
const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open: menuOpen, menuStyle, showAnchored, close: closeMenu } = useAnchoredMenu(menuRef);
const saving = ref(false);
const copyStarted = ref(false);
let copyTimer = 0;

onUnmounted(() => window.clearTimeout(copyTimer));

const id = computed(() => props.device.id);
const name = computed(() => deviceDisplayName(props.device));
const enabled = computed(() => props.device.enabled !== false);
const via = computed(() => {
  const target = props.device.host ?? '';
  return target === '' || target === name.value ? 'SSH' : `SSH · ${target}`;
});
const state = computed(() => deviceDisplayState(id.value, props.device, {
  loaded: true,
  connecting: saving.value || store.connecting[id.value] === true,
  settledFailure: store.settledFailures[id.value],
}));
const upgrade = computed<AppDeviceUpgradeStatus | undefined>(() => {
  const status = store.upgradeStatus(id.value);
  if (status !== 'failed') return status;
  return state.value === 'ready' || state.value === 'outdated' ? status : undefined;
});
const retrying = computed(() => upgrade.value === undefined
  && state.value === 'connecting'
  && (props.device.connectError !== undefined || props.device.connectFailure !== undefined));
const failed = computed(() => upgrade.value === undefined && (state.value === 'failed' || state.value === 'outdated'));
const showsFailure = computed(() => failed.value || retrying.value);
const upgradeInline = computed(() => store.canUpgrade(id.value) && state.value === 'outdated');
const canReconnect = computed(() => showsFailure.value && !upgradeInline.value);
const copy = computed<DeviceProviderCopy | undefined>(() => (copyStarted.value && state.value === 'ready' ? store.providerCopies[id.value] : undefined));
const notice = computed<'needsModels' | 'copyFailed' | 'copying' | 'copied' | undefined>(() => {
  if (state.value === 'ready' && store.needsLogin(id.value)) return 'needsModels';
  if (copy.value?.status === 'failed') return 'copyFailed';
  if (copy.value?.status === 'copying') return 'copying';
  if (copy.value?.status === 'done') return 'copied';
  return undefined;
});
const noticeExpandable = computed(() => notice.value === 'needsModels' || notice.value === 'copyFailed');
const expandable = computed(() => showsFailure.value || noticeExpandable.value);
const failureOpen = computed(() => props.expanded && showsFailure.value);
const noticeOpen = computed(() => props.expanded && noticeExpandable.value);
const account = computed(() => (state.value === 'ready' ? store.accounts[id.value] : undefined));

const stateLabel = computed(() => {
  if (upgrade.value !== undefined) return t(`workspace.deviceUpgrade.${upgrade.value}`);
  return t(`workspace.deviceState.${retrying.value ? 'retrying' : state.value}`);
});

const dot = computed(() => {
  if (upgrade.value !== undefined) return upgrade.value === 'failed' ? 'error' : 'running';
  if (state.value === 'ready') return 'ok';
  if (state.value === 'connecting') return 'running';
  return failed.value ? 'error' : 'idle';
});

const failureSummary = computed(() => failureText.label(props.device.connectFailure, props.device.remoteVersion)
  || (props.device.connectError ?? '').split('\n', 1)[0]?.trim()
  || t('settings.devices.showDetails'));

const duplicateText = computed(() => {
  const original = props.device.duplicateOf;
  if (state.value !== 'duplicate' || original === undefined) return '';
  return t('settings.devices.duplicateOf', { name: store.displayName(original) ?? original });
});

const noticeText = computed(() => {
  if (notice.value === 'needsModels') return t('settings.devices.setupNeeded');
  if (notice.value === 'copyFailed') return t('settings.devices.copyFailedStatus');
  if (notice.value === 'copying') return t('settings.devices.copyingStatus');
  if (copy.value?.status !== 'done') return '';
  const names = copy.value.result.providers.map((provider) => providerDisplayName(provider, t, providerCatalog.providers));
  return names.length === 0
    ? t('settings.devices.localNone')
    : t('settings.devices.localCopied', { names: new Intl.ListFormat(locale.value, { type: 'conjunction' }).format(names) });
});

const setupText = computed(() => {
  if (copy.value?.status === 'failed') return t('settings.devices.localFailed');
  if (copy.value?.status === 'done' && copy.value.result.providers.length === 0) return t('settings.devices.localNone');
  return t('settings.devices.setupHint');
});

watch(() => copy.value?.status, (status) => {
  window.clearTimeout(copyTimer);
  if (status !== 'done') return;
  copyTimer = window.setTimeout(() => {
    copyStarted.value = false;
  }, COPY_FEEDBACK_MS);
});

async function toggleMenu(event: MouseEvent): Promise<void> {
  if (menuOpen.value) {
    closeMenu();
    return;
  }
  if (state.value === 'ready' && store.accounts[id.value] === undefined) void store.loadAccount(id.value);
  await showAnchored(event, 'right');
}

function onLead(): void {
  if (expandable.value) emit('toggle');
}

async function reconnect(): Promise<void> {
  closeMenu();
  try {
    await store.connect(id.value);
  } catch {
    await store.load().catch(() => undefined);
  }
}

async function setEnabled(value: boolean): Promise<void> {
  closeMenu();
  if (saving.value || value === enabled.value) return;
  emit('error', '');
  saving.value = true;
  try {
    await store.save(id.value, { ...deviceDefinition(props.device), enabled: value ? undefined : false });
  } catch {
    emit('error', t('settings.devices.saveFailed'));
    return;
  } finally {
    saving.value = false;
  }
  if (value) void reconnect();
}

function upgradeDevice(): void {
  closeMenu();
  void store.upgrade(id.value);
}

function startProject(): void {
  closeMenu();
  props.createProject?.(id.value);
}

function edit(): void {
  closeMenu();
  emit('edit');
}

function copyProviders(): void {
  copyStarted.value = true;
  void store.copyProviders(id.value);
}

async function confirmCopy(): Promise<void> {
  closeMenu();
  if (await failureText.confirmCopy(name.value)) copyProviders();
}

function signIn(): void {
  closeMenu();
  store.openLogin(id.value);
}

async function signOut(): Promise<void> {
  closeMenu();
  emit('error', '');
  try {
    await store.signOut(id.value);
  } catch {
    emit('error', t('settings.devices.signOutFailed'));
  }
}

async function remove(): Promise<void> {
  closeMenu();
  emit('error', '');
  try {
    await removeDevice(props.device);
  } catch {
    emit('error', t('settings.devices.deleteFailed'));
  }
}
</script>

<template>
  <DeviceRow
    :device-id="device.id"
    :name="name"
    icon="server"
    :dot="dot"
    :state="stateLabel"
    :via="via"
    :danger="upgrade === 'failed' || failed"
    :dimmed="!enabled"
    :flash="flash"
    :expandable="expandable"
    :menu-open="menuOpen"
    @lead="onLead"
    @menu="toggleMenu"
  >
    <template #status>
      <span v-if="upgrade === 'failed' && device.upgradeError" class="dr-detail" :title="device.upgradeError">{{ device.upgradeError.split('\n', 1)[0] }}</span>
      <Tooltip v-else-if="showsFailure" :text="device.connectError">
        <button type="button" class="dr-detail ssh-toggle ssh-toggle--failure" :aria-expanded="failureOpen" @click.stop="emit('toggle')">
          <span class="ssh-toggle-text">{{ failureSummary }}</span>
          <Icon :name="failureOpen ? 'chevron-down' : 'chevron-right'" size="sm" />
        </button>
      </Tooltip>
      <button v-else-if="noticeExpandable" type="button" class="dr-detail ssh-toggle ssh-toggle--notice" :aria-expanded="noticeOpen" @click.stop="emit('toggle')">
        <span class="ssh-toggle-text">{{ noticeText }}</span>
        <Icon :name="noticeOpen ? 'chevron-down' : 'chevron-right'" size="sm" />
      </button>
      <span v-else-if="notice" class="dr-detail ssh-notice" :title="noticeText">{{ noticeText }}</span>
      <span v-else-if="duplicateText" class="dr-detail ssh-notice" :title="duplicateText">{{ duplicateText }}</span>
    </template>
    <template #action>
      <Button v-if="upgradeInline" class="dr-action dr-upgrade" variant="secondary" size="xs" @click="upgradeDevice">{{ t('settings.devices.upgradeShort') }}</Button>
      <Button v-else-if="canReconnect" class="dr-action dr-reconnect" variant="secondary" size="xs" :loading="retrying" @click="reconnect">{{ t('settings.devices.reconnect') }}</Button>
      <Button v-else-if="!enabled" class="dr-action dr-connect" variant="secondary" size="xs" :loading="saving" @click="setEnabled(true)">{{ t('settings.devices.connect') }}</Button>
    </template>

    <div v-if="failureOpen" class="ssh-panel ssh-failure">
      <DeviceTestResult
        state="failed"
        :endpoint="device.host ?? ''"
        :failure="upgradeInline ? undefined : device.connectFailure"
        :hint="failureText.hint(device.connectFailure, { host: device.host, name })"
        :detail="device.connectError ?? ''"
      />
      <div class="ssh-panel-actions">
        <Button class="ssh-edit" variant="secondary" size="xs" @click="edit">{{ t('settings.devices.edit') }}</Button>
      </div>
    </div>
    <div v-else-if="noticeOpen && notice === 'needsModels'" class="ssh-panel">
      <p class="ssh-setup-text" :class="{ 'ssh-setup-text--danger': copy?.status === 'failed' }">{{ setupText }}</p>
      <div class="ssh-panel-actions">
        <Button class="ssh-sign-in" variant="primary" size="xs" @click="signIn">{{ t('workspace.deviceNotice.signIn') }}</Button>
        <Button class="ssh-copy-local" variant="secondary" size="xs" :loading="store.providerCopies[device.id]?.status === 'copying'" @click="confirmCopy">{{ t('workspace.deviceNotice.useLocal') }}</Button>
      </div>
    </div>
    <div v-else-if="noticeOpen" class="ssh-panel">
      <Button class="ssh-copy-retry" variant="secondary" size="xs" @click="copyProviders">{{ t('settings.devices.retry') }}</Button>
    </div>

    <Transition name="ui-menu-pop">
      <Menu v-if="menuOpen" ref="menuRef" class="ui-menu-floating dr-menu" :style="menuStyle" @click.stop>
        <MenuItem v-if="createProject && state === 'ready'" class="dr-menu-project" @click="startProject">
          <Icon name="folder-plus" size="sm" />{{ t('workspace.dialog.createTitle') }}
        </MenuItem>
        <MenuItem class="dr-menu-edit" @click="edit">
          <Icon name="pencil" size="sm" />{{ t('settings.devices.edit') }}
        </MenuItem>
        <MenuItem v-if="enabled" class="dr-menu-reconnect" @click="reconnect">
          <Icon name="refresh" size="sm" />{{ t('settings.devices.reconnect') }}
        </MenuItem>
        <MenuItem v-if="store.canUpgrade(device.id) && !upgradeInline" class="dr-menu-upgrade" @click="upgradeDevice">
          <Icon name="download" size="sm" />{{ t('settings.devices.upgrade') }}
        </MenuItem>
        <template v-if="state === 'ready'">
          <MenuItem separator />
          <MenuItem v-if="account?.status === 'signedOut'" class="dr-menu-sign-in" @click="signIn">
            <Icon name="log-in" size="sm" />{{ t('workspace.deviceNotice.signIn') }}
          </MenuItem>
          <MenuItem v-else-if="account?.status === 'signedIn'" class="dr-menu-sign-out" @click="signOut">
            <Icon name="log-out" size="sm" />{{ t('settings.devices.kimiSignOut') }}
          </MenuItem>
          <MenuItem class="dr-menu-copy" :disabled="store.providerCopies[device.id]?.status === 'copying'" @click="confirmCopy">
            <Icon name="copy" size="sm" />{{ t('settings.devices.copyLocal') }}
          </MenuItem>
        </template>
        <MenuItem separator />
        <MenuItem v-if="enabled" class="dr-menu-disconnect" @click="setEnabled(false)">
          <Icon name="link-off" size="sm" />{{ t('settings.devices.disconnect') }}
        </MenuItem>
        <MenuItem class="dr-menu-delete" danger @click="remove">
          <Icon name="trash" size="sm" />{{ t('settings.devices.delete') }}
        </MenuItem>
      </Menu>
    </Transition>
  </DeviceRow>
</template>

<style scoped>
.dr-action { flex: none; }
.ssh-toggle { display: inline-flex; align-items: center; padding: 0; border: none; background: none; color: inherit; font: inherit; cursor: pointer; }
.ssh-toggle:hover { color: var(--color-text); }
.ssh-toggle:focus-visible { outline: none; border-radius: var(--radius-sm); box-shadow: var(--p-focus-ring); }
.ssh-toggle :deep(svg) { flex: none; }
.ssh-toggle--notice { color: var(--color-warning); }
.ssh-toggle-text { overflow: hidden; min-width: 0; text-overflow: ellipsis; white-space: nowrap; }
.ssh-notice { color: var(--color-text-muted); }
.ssh-panel { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); padding: 0 var(--space-4) var(--space-3) calc(var(--space-4) + 32px + var(--space-3)); font-family: var(--font-ui); }
.ssh-failure > :first-child { align-self: stretch; min-width: 0; }
.ssh-failure :deep(.etr) { max-height: none; padding: 0; overflow: visible; background: none; border-radius: 0; }
.ssh-panel-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.ssh-setup-text { margin: 0; color: var(--color-text-muted); font-size: var(--text-xs); }
.ssh-setup-text--danger { color: var(--color-danger); }
</style>
