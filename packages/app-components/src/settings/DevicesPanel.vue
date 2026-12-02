<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppDevice } from '@moonshot-ai/app-core/api';
import { copyTextToClipboard, isLongOffline, LONG_OFFLINE_DAYS } from '@moonshot-ai/app-core/lib';
import { track } from '@moonshot-ai/app-client/contracts';
import { authStore, devicesStore, type MyDevice } from '@moonshot-ai/app-client/stores';
import { Banner, Button, Icon, IconButton, Menu, MenuItem, Spinner } from '@moonshot-ai/app-ui';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';
import { useDeviceRowReveal } from '../composables/useDeviceRowReveal';
import AccountDeviceRow from './AccountDeviceRow.vue';
import SshDeviceEditor from './SshDeviceEditor.vue';
import SshDeviceRow from './SshDeviceRow.vue';

defineProps<{
  openSshConfig?: (path: string) => void;
  pickIdentityFile?: (defaultPath?: string) => Promise<string | undefined>;
  createProject?: (deviceId: string) => void;
}>();

const emit = defineEmits<{
  login: [];
}>();

type ListedDevice =
  | { readonly id: string; readonly kind: 'account'; readonly row: MyDevice }
  | { readonly id: string; readonly kind: 'ssh'; readonly device: AppDevice };

interface DeviceGroup {
  readonly key: 'inUse' | 'notInUse';
  readonly label: string;
  readonly devices: readonly ListedDevice[];
}

type ListNotice = 'signedOut' | 'loading' | 'loadFailed' | 'empty' | 'noneRecent';

const RC_COMMAND = 'kimi rc --background';
const COPIED_MS = 1200;

const { t } = useI18n();
const store = devicesStore();
const signedIn = computed(() => authStore().signedIn);
const rootEl = ref<HTMLElement>();
const addMenuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open: addMenuOpen, menuStyle: addMenuStyle, showAnchored: showAddMenu, close: closeAddMenu } = useAnchoredMenu(addMenuRef);
const { flashId, reveal } = useDeviceRowReveal(rootEl);
const editor = ref<{ deviceId?: string } | null>(null);
const expandedId = ref('');
const accountGuide = ref(false);
const commandCopied = ref(false);
const foldOpen = ref(false);
const error = ref('');
const loadFailed = ref(false);
const now = ref(Date.now());
let commandCopiedTimer = 0;

const accountRows = computed(() => (signedIn.value ? store.myDevices : []));
const folded = computed(() => accountRows.value.filter((row) => (
  row.device === undefined && row.registration !== undefined && isLongOffline(row.registration, now.value)
)));
const listed = computed<ListedDevice[]>(() => [
  ...accountRows.value.filter((row) => !folded.value.includes(row)).map((row) => ({ id: row.id, kind: 'account' as const, row })),
  ...store.devices.filter((device) => device.connection === 'ssh').map((device) => ({ id: device.id, kind: 'ssh' as const, device })),
]);
const groups = computed<DeviceGroup[]>(() => {
  const inUse = listed.value.filter(isInUse);
  const notInUse = listed.value.filter((entry) => !isInUse(entry));
  const result: DeviceGroup[] = [];
  if (inUse.length > 0) result.push({ key: 'inUse', label: t('settings.devices.inUse'), devices: inUse });
  if (notInUse.length > 0 || folded.value.length > 0) result.push({ key: 'notInUse', label: t('settings.devices.notInUse'), devices: notInUse });
  return result;
});
const notice = computed<ListNotice | undefined>(() => {
  if (!signedIn.value) return 'signedOut';
  if (store.registrationsError !== null) return 'loadFailed';
  if (store.registrations === null) return 'loading';
  if (listed.value.length > 0) return undefined;
  return folded.value.length > 0 ? 'noneRecent' : 'empty';
});
const usage = computed(() => {
  const registrations = store.registrations;
  if (!signedIn.value || registrations === null || store.maxDevices === undefined || registrations.length < store.maxDevices) return '';
  return t('settings.devices.deviceLimit', { max: store.maxDevices });
});

function isInUse(entry: ListedDevice): boolean {
  const device = entry.kind === 'account' ? entry.row.device : entry.device;
  return device !== undefined && device.enabled !== false;
}

onMounted(() => {
  void reload();
  if (signedIn.value) void store.loadRegistrations();
});

onUnmounted(() => window.clearTimeout(commandCopiedTimer));

watch(signedIn, (value) => {
  if (value) void store.loadRegistrations();
});

function applyFocus(): void {
  const targetId = store.focusDeviceId;
  const openAdd = store.addIfEmpty;
  if ((targetId === null && !openAdd) || !store.loaded) return;
  store.requestFocus(null);
  if (openAdd && !store.devices.some((device) => device.connection === 'ssh')) {
    openEditor();
    return;
  }
  if (targetId === null) return;
  editor.value = null;
  if (folded.value.some((row) => row.id === targetId)) foldOpen.value = true;
  expandedId.value = targetId;
  reveal(targetId);
}

watch(() => [store.focusDeviceId, store.addIfEmpty, store.loaded] as const, applyFocus, { immediate: true });

async function reload(): Promise<void> {
  loadFailed.value = false;
  try {
    await store.load();
  } catch {
    loadFailed.value = true;
  }
}

function refresh(): void {
  track('remote_control_action', { action: 'refresh_devices' });
  now.value = Date.now();
  if (signedIn.value) void store.loadRegistrations();
  void reload();
}

async function toggleAddMenu(event: MouseEvent): Promise<void> {
  if (addMenuOpen.value) {
    closeAddMenu();
    return;
  }
  await showAddMenu(event, 'right');
}

function showAccountGuide(): void {
  closeAddMenu();
  accountGuide.value = true;
}

async function copyCommand(): Promise<void> {
  if (!await copyTextToClipboard(RC_COMMAND)) return;
  commandCopied.value = true;
  window.clearTimeout(commandCopiedTimer);
  commandCopiedTimer = window.setTimeout(() => {
    commandCopied.value = false;
  }, COPIED_MS);
}

function openEditor(deviceId?: string): void {
  closeAddMenu();
  error.value = '';
  editor.value = deviceId === undefined ? {} : { deviceId };
}

function onSaved(deviceId: string, expandOnFailure: boolean): void {
  editor.value = null;
  if (expandOnFailure) expandedId.value = deviceId;
  reveal(deviceId);
}

function toggleExpanded(deviceId: string): void {
  expandedId.value = expandedId.value === deviceId ? '' : deviceId;
}

function showError(message: string): void {
  error.value = message;
}
</script>

<template>
  <div ref="rootEl" class="dp">
    <section v-if="$slots['this-device']" v-show="editor === null" class="dp-section dp-this-device" :aria-label="t('settings.devices.thisDevice')">
      <h3 class="dp-title">{{ t('settings.devices.thisDevice') }}</h3>
      <slot name="this-device" />
    </section>

    <SshDeviceEditor
      v-if="editor"
      :device-id="editor.deviceId"
      :open-ssh-config="openSshConfig"
      :pick-identity-file="pickIdentityFile"
      @close="editor = null"
      @saved="onSaved"
    />
    <section v-else class="dp-section dp-others" :aria-label="t('settings.devices.otherDevices')">
      <div class="dp-head">
        <span class="dp-head-copy">
          <h3 class="dp-title">{{ t('settings.devices.otherDevices') }}</h3>
          <span class="dp-hint">{{ t('settings.devices.otherDevicesHint') }}</span>
        </span>
        <span class="dp-head-actions">
          <span v-if="usage" class="dp-usage">{{ usage }}</span>
          <IconButton
            class="dp-refresh"
            size="sm"
            :label="t('remoteControl.refreshDevices')"
            :tooltip="t('remoteControl.refresh')"
            :disabled="store.registrationsLoading"
            @click="refresh"
          >
            <Spinner v-if="store.registrationsLoading" size="xs" />
            <Icon v-else name="refresh" />
          </IconButton>
          <Button class="dp-add" variant="secondary" size="sm" aria-haspopup="menu" :aria-expanded="addMenuOpen" @click.stop="toggleAddMenu">
            <Icon name="plus" size="sm" />{{ t('settings.devices.addDevice') }}
          </Button>
        </span>
      </div>

      <div v-if="accountGuide" class="dp-guide" role="note">
        <span class="dp-guide-copy">
          <span class="dp-guide-title">{{ t('settings.devices.addViaAccount') }}</span>
          <i18n-t keypath="settings.devices.accountGuide" tag="span" class="dp-guide-text">
            <template #command><code class="dp-command">{{ RC_COMMAND }}</code></template>
          </i18n-t>
        </span>
        <Button class="dp-guide-command" variant="secondary" size="xs" @click="copyCommand">
          <Icon :name="commandCopied ? 'check' : 'copy'" size="sm" />{{ t(commandCopied ? 'settings.copied' : 'settings.devices.copyCommand') }}
        </Button>
        <IconButton class="dp-guide-close" size="sm" :label="t('common.close')" @click="accountGuide = false">
          <Icon name="close" />
        </IconButton>
      </div>

      <div class="settings-group dp-list">
        <div v-if="notice === 'signedOut'" class="dp-notice">
          <span class="dp-notice-text">{{ t('settings.devices.myDevicesSignedOut') }}</span>
          <Button class="dp-log-in" variant="secondary" size="xs" @click="emit('login')">{{ t('settings.devices.logIn') }}</Button>
        </div>
        <div v-else-if="notice === 'loading'" class="dp-notice dp-notice--center" role="status">
          <Spinner size="sm" />
        </div>
        <div v-else-if="notice === 'loadFailed'" class="dp-notice dp-notice--danger">
          <span class="dp-notice-text" :title="store.registrationsError ?? undefined">{{ t('remoteControl.devicesLoadFailed') }}</span>
          <Button class="dp-retry" variant="secondary" size="xs" @click="refresh">{{ t('remoteControl.retry') }}</Button>
        </div>
        <div v-else-if="notice === 'empty'" class="dp-notice dp-notice--empty">
          {{ t('settings.devices.myDevicesEmpty', { command: RC_COMMAND }) }}
        </div>
        <div v-else-if="notice === 'noneRecent'" class="dp-notice dp-notice--empty">
          {{ t('settings.devices.myDevicesNoneRecent', { days: LONG_OFFLINE_DAYS, command: RC_COMMAND }) }}
        </div>

        <div v-for="group in groups" :key="group.key" class="dp-group" role="list" :aria-label="group.label">
          <div class="dp-group-label" aria-hidden="true">{{ group.label }}</div>
          <template v-for="entry in group.devices" :key="entry.id">
            <AccountDeviceRow
              v-if="entry.kind === 'account'"
              :row="entry.row"
              :flash="flashId === entry.id"
              :create-project="createProject"
              @error="showError"
            />
            <SshDeviceRow
              v-else
              :device="entry.device"
              :expanded="expandedId === entry.id"
              :flash="flashId === entry.id"
              :create-project="createProject"
              @toggle="toggleExpanded(entry.id)"
              @edit="openEditor(entry.id)"
              @error="showError"
            />
          </template>
          <template v-if="group.key === 'notInUse' && folded.length > 0">
            <button type="button" class="dp-fold" :aria-expanded="foldOpen" @click="foldOpen = !foldOpen">
              <Icon :name="foldOpen ? 'chevron-down' : 'chevron-right'" size="sm" />
              <span>{{ t('settings.devices.longOffline', { n: folded.length, days: LONG_OFFLINE_DAYS }) }}</span>
            </button>
            <template v-if="foldOpen">
              <AccountDeviceRow
                v-for="row in folded"
                :key="row.id"
                :row="row"
                :flash="flashId === row.id"
                :create-project="createProject"
                @error="showError"
              />
            </template>
          </template>
        </div>
      </div>

      <Banner v-if="error" variant="danger" role="alert">{{ error }}</Banner>
      <Banner v-if="loadFailed" variant="warning">{{ t('settings.devices.statusFailed') }}</Banner>
    </section>

    <Transition name="ui-menu-pop">
      <Menu v-if="addMenuOpen" ref="addMenuRef" class="ui-menu-floating dp-add-menu" :style="addMenuStyle" @click.stop>
        <MenuItem class="dp-add-account" :description="t('settings.devices.addViaAccountHint')" @click="showAccountGuide">
          <template #icon><Icon name="device-desktop" size="sm" /></template>
          {{ t('settings.devices.addViaAccount') }}
        </MenuItem>
        <MenuItem class="dp-add-ssh" :description="t('settings.devices.addViaSshHint')" @click="openEditor()">
          <template #icon><Icon name="server" size="sm" /></template>
          {{ t('settings.devices.addViaSsh') }}
        </MenuItem>
      </Menu>
    </Transition>
  </div>
</template>

<style scoped src="./settings-common.css"></style>

<style scoped>
.dp { display: flex; flex-direction: column; gap: var(--space-8); }
.dp-section { display: flex; flex-direction: column; gap: var(--space-3); }
.dp-title { margin: 0; color: var(--color-text); font-family: var(--font-ui); font-size: var(--text-base); font-weight: var(--weight-medium); }
.dp-head { display: flex; align-items: flex-end; justify-content: space-between; gap: var(--space-3); }
.dp-head-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dp-hint, .dp-usage { color: var(--color-text-faint); font-family: var(--font-ui); font-size: var(--text-xs); }
.dp-head-actions { display: flex; flex: none; align-items: center; gap: var(--space-2); }
.dp-guide { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-2) var(--space-3) var(--space-4); border: var(--p-hairline) solid var(--color-line); border-radius: var(--radius-xl); font-family: var(--font-ui); }
.dp-guide-copy { display: flex; flex: 1; flex-direction: column; gap: 2px; min-width: 0; }
.dp-guide-title { color: var(--color-text); font-size: var(--text-sm); font-weight: var(--weight-medium); }
.dp-guide-text { color: var(--color-text-muted); font-size: var(--text-xs); line-height: var(--leading-normal); }
.dp-command { font-family: var(--font-mono); white-space: nowrap; }
.dp-guide-command { flex: none; }
.dp-guide-close { flex: none; color: var(--color-text-faint); }
.dp-notice { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-3) var(--space-3) var(--space-3) var(--space-4); color: var(--color-text-muted); font-family: var(--font-ui); font-size: var(--text-sm); }
.dp-notice-text { flex: 1; overflow: hidden; min-width: 0; text-overflow: ellipsis; }
.dp-notice--center { justify-content: center; }
.dp-notice--danger .dp-notice-text { color: var(--color-danger); }
.dp-notice--empty { justify-content: center; padding: var(--space-4); color: var(--color-text-faint); font-size: var(--text-xs); line-height: var(--leading-normal); text-align: center; }
.dp-notice + .dp-group, .dp-group + .dp-group { border-top: var(--p-hairline) solid var(--color-line); }
.dp-group-label { padding: var(--space-3) var(--space-4) var(--space-1); color: var(--color-text-faint); font-family: var(--font-ui); font-size: var(--text-xs); }
.dp-fold { display: flex; align-items: center; gap: var(--space-1); width: 100%; min-height: 40px; padding: 0 var(--space-4); border: none; border-top: var(--p-hairline) solid var(--color-line); background: transparent; color: var(--color-text-muted); font-family: var(--font-ui); font-size: var(--text-xs); text-align: left; cursor: pointer; }
.dp-group-label + .dp-fold { border-top: none; }
.dp-fold + :deep(.dr) { border-top: var(--p-hairline) solid var(--color-line); }
.dp-fold:hover { background: var(--color-hover); color: var(--color-text); }
.dp-fold:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
</style>
