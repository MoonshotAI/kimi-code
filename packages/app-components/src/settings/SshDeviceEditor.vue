<script setup lang="ts">
import { v4 as randomUUID } from 'uuid';
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppDevice, AppDeviceConnectFailure, AppSshConfigHost, AppSshConfigHosts, AppSshDeviceDefinition } from '@moonshot-ai/app-core/api';
import { deviceDisplayName } from '@moonshot-ai/app-core/lib';
import { devicesStore } from '@moonshot-ai/app-client/stores';
import { Banner, Button, Field, Icon, IconButton, Input, isImeKeyEvent, SegmentedControl, Spinner } from '@moonshot-ai/app-ui';
import { useDeviceFailureText } from '../composables/useDeviceFailureText';
import { useSshDeviceRemoval } from '../composables/useSshDeviceRemoval';
import DeviceTestResult from './DeviceTestResult.vue';

const props = defineProps<{
  deviceId?: string;
  openSshConfig?: (path: string) => void;
  pickIdentityFile?: (defaultPath?: string) => Promise<string | undefined>;
}>();

const emit = defineEmits<{
  close: [];
  saved: [deviceId: string, expandOnFailure: boolean];
}>();

const { t } = useI18n();
const store = devicesStore();
const failureText = useDeviceFailureText();
const removeDevice = useSshDeviceRemoval();
const addTab = ref<'config' | 'manual'>('config');
const name = ref('');
const host = ref('');
const identityFile = ref('');
const remoteBin = ref('');
const advancedOpen = ref(false);
const busy = ref(false);
const testing = ref(false);
const error = ref('');
const testFailure = ref<{ failure?: AppDeviceConnectFailure; reason: string; hint: string; detail: string }>();
const backButton = ref<InstanceType<typeof IconButton>>();
const nameInput = ref<InstanceType<typeof Input>>();
const sshHosts = ref<AppSshConfigHosts | null>(null);
const sshHostsLoading = ref(false);
const sshHostsFailed = ref(false);
const addingHost = ref('');
const targetTouched = ref(false);
let testAbort: AbortController | undefined;

const editing = computed(() => props.deviceId !== undefined);
const original = computed(() => (props.deviceId === undefined ? undefined : store.deviceFor(props.deviceId)));
const testState = computed(() => (testing.value ? 'running' : testFailure.value ? 'failed' : undefined));
const nameError = computed(() => {
  const value = name.value.trim();
  if (value === '') return t('settings.devices.nameRequired');
  if (value.length > 64) return t('settings.devices.nameTooLong');
  if (store.devices.some((row) => deviceDisplayName(row) === value && row.id !== props.deviceId)) return t('settings.devices.nameDuplicate');
  return '';
});
const targetError = computed(() => host.value.trim() === '' ? t('settings.devices.targetRequired') : '');
const canSubmit = computed(() => nameError.value === '' && targetError.value === '' && !busy.value);
const configuredHosts = computed(() => new Set(store.devices.filter((row) => row.connection === 'ssh').map((row) => row.host)));
const detectedHosts = computed(() => (sshHosts.value?.hosts ?? []).filter((entry) => !configuredHosts.value.has(entry.alias)));
const showForm = computed(() => editing.value || addTab.value === 'manual');
const showHostPicker = computed(() => !editing.value && addTab.value === 'config');
const addSourceOptions = computed(() => [
  { value: 'config', label: t('settings.devices.sshHostsTitle') },
  { value: 'manual', label: t('settings.devices.addManually') },
]);
const writeBlocked = computed(() => busy.value || testing.value || addingHost.value !== '');

onMounted(() => {
  fillForm(original.value);
  if (editing.value) void nextTick(() => nameInput.value?.focus());
  else void openAddPage();
});

onUnmounted(() => testAbort?.abort());

function fillForm(row: AppDevice | undefined): void {
  name.value = row === undefined ? '' : deviceDisplayName(row);
  host.value = row?.host ?? '';
  identityFile.value = row?.identityFile ?? '';
  remoteBin.value = row?.remoteBin ?? '';
  advancedOpen.value = remoteBin.value !== '';
}

async function openAddPage(): Promise<void> {
  await loadHosts();
  if (detectedHosts.value.length > 0) {
    addTab.value = 'config';
    void nextTick(() => backButton.value?.el?.focus({ preventScroll: true }));
    return;
  }
  addTab.value = 'manual';
  void nextTick(() => nameInput.value?.focus());
}

async function loadHosts(): Promise<void> {
  if (sshHostsLoading.value) return;
  sshHostsLoading.value = true;
  sshHostsFailed.value = false;
  try {
    sshHosts.value = await store.loadSshConfig();
  } catch {
    sshHostsFailed.value = true;
  } finally {
    sshHostsLoading.value = false;
  }
}

function hostTarget(entry: AppSshConfigHost): string {
  const hostName = entry.hostName ?? entry.alias;
  const withUser = entry.user === undefined ? hostName : `${entry.user}@${hostName}`;
  return entry.port === undefined ? withUser : `${withUser}:${entry.port}`;
}

function availableName(alias: string): string {
  const base = alias.slice(0, 64);
  const taken = new Set(store.devices.map(deviceDisplayName));
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base.slice(0, 60)}-${suffix}`)) suffix++;
  return `${base.slice(0, 60)}-${suffix}`;
}

function clearResult(): void {
  error.value = '';
  testFailure.value = undefined;
}

function cancelTest(): void {
  testAbort?.abort();
  testAbort = undefined;
  testing.value = false;
  clearResult();
}

async function browseIdentityFile(): Promise<void> {
  if (props.pickIdentityFile === undefined) return;
  const configPath = sshHosts.value?.configPath;
  const picked = await props.pickIdentityFile(configPath === undefined ? undefined : configPath.replace(/[\\/][^\\/]+$/, ''));
  if (picked === undefined) return;
  identityFile.value = picked;
  clearResult();
}

function setAddSource(source: string): void {
  const next = source === 'manual' ? 'manual' : 'config';
  if (addTab.value === next) return;
  if (next === 'config') cancelTest();
  addTab.value = next;
  clearResult();
  if (next === 'manual') void nextTick(() => nameInput.value?.focus());
}

function back(): void {
  cancelTest();
  emit('close');
}

function cancel(): void {
  if (testing.value) cancelTest();
  else back();
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented || isImeKeyEvent(event) || busy.value) return;
  event.preventDefault();
  cancel();
}

function draftDefinition(): AppSshDeviceDefinition {
  const displayName = name.value.trim();
  const target = host.value.trim();
  const unnamed = original.value !== undefined && original.value.name === undefined && displayName === original.value.id;
  return {
    connection: 'ssh',
    host: /^[^\s:/]+:\d+$/.test(target) ? `ssh://${target}` : target,
    identityFile: identityFile.value.trim() || undefined,
    remoteBin: remoteBin.value.trim() || undefined,
    name: unnamed ? undefined : displayName,
    enabled: original.value?.enabled === false ? false : undefined,
  };
}

function connectionKey(value: Pick<AppDevice, 'host' | 'identityFile' | 'remoteBin'>): string {
  return JSON.stringify([value.host, value.identityFile, value.remoteBin]);
}

async function test(): Promise<boolean> {
  const controller = new AbortController();
  testAbort = controller;
  testing.value = true;
  clearResult();
  try {
    const result = await store.test(draftDefinition(), controller.signal);
    if (controller.signal.aborted) return false;
    if (result.connected) return true;
    testFailure.value = {
      failure: result.connectFailure,
      reason: failureText.label(result.connectFailure, result.remoteVersion),
      hint: failureText.hint(result.connectFailure, { host: draftDefinition().host, name: name.value.trim() }),
      detail: result.connectError ?? '',
    };
    return false;
  } catch (cause) {
    if (controller.signal.aborted) return false;
    testFailure.value = { reason: '', hint: '', detail: cause instanceof Error ? cause.message : String(cause) };
    return false;
  } finally {
    if (testAbort === controller) {
      testAbort = undefined;
      testing.value = false;
    }
  }
}

function newDeviceId(): string {
  let deviceId: string;
  do deviceId = `device-${randomUUID().slice(0, 8)}`;
  while (store.devices.some((row) => row.id === deviceId));
  return deviceId;
}

async function connect(deviceId: string): Promise<void> {
  try {
    await store.connect(deviceId);
  } catch {
    await store.load().catch(() => undefined);
  }
}

async function writeDevice(saved: AppSshDeviceDefinition, expandOnFailure = false): Promise<void> {
  busy.value = true;
  clearResult();
  try {
    const deviceId = props.deviceId ?? newDeviceId();
    try {
      await store.save(deviceId, saved);
    } catch {
      error.value = t('settings.devices.saveFailed');
      return;
    }
    emit('saved', deviceId, expandOnFailure);
    if (saved.enabled !== false) void connect(deviceId);
  } finally {
    busy.value = false;
  }
}

async function save(): Promise<void> {
  targetTouched.value = true;
  if (!canSubmit.value || testing.value) return;
  const saved = draftDefinition();
  const before = original.value;
  const needsTest = saved.enabled !== false && (before === undefined || connectionKey(saved) !== connectionKey(before));
  if (needsTest && !await test()) return;
  await writeDevice(saved);
}

async function saveAnyway(): Promise<void> {
  if (!canSubmit.value || testing.value) return;
  await writeDevice(draftDefinition(), true);
}

async function addHost(entry: AppSshConfigHost): Promise<void> {
  if (writeBlocked.value) return;
  addingHost.value = entry.alias;
  try {
    await writeDevice({ connection: 'ssh', name: availableName(entry.alias), host: entry.alias }, true);
  } finally {
    addingHost.value = '';
  }
}

async function remove(device: AppDevice): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    if (await removeDevice(device)) emit('close');
  } catch {
    error.value = t('settings.devices.deleteFailed');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <section class="re-page" @keydown="onKeydown">
    <div class="re-page-head">
      <IconButton ref="backButton" class="re-nav" size="sm" :label="t('settings.devices.back')" @click="back">
        <Icon name="arrow-left" size="sm" />
      </IconButton>
      <span class="re-page-title">{{ editing && original ? deviceDisplayName(original) : t('settings.devices.add') }}</span>
    </div>

    <div v-if="!editing" class="re-hosts-head">
      <SegmentedControl
        size="sm"
        :model-value="addTab"
        :options="addSourceOptions"
        :disabled="busy"
        @update:model-value="setAddSource"
      />
      <div v-if="showHostPicker" class="re-hosts-actions">
        <IconButton v-if="openSshConfig && sshHosts?.exists" class="re-hosts-open" size="sm" :label="t('settings.devices.openSshConfig')" :tooltip="t('settings.devices.openSshConfig')" @click="openSshConfig(sshHosts.configPath)">
          <Icon name="external-link" size="sm" />
        </IconButton>
        <IconButton class="re-hosts-refresh" size="sm" :label="t('settings.devices.sshHostsRefresh')" :tooltip="t('settings.devices.sshHostsRefresh')" :disabled="sshHostsLoading" @click="loadHosts">
          <Icon name="refresh" size="sm" />
        </IconButton>
      </div>
    </div>

    <template v-if="showForm">
      <p class="re-page-hint">{{ t('settings.devices.formHint') }}</p>

      <Field :label="t('settings.devices.nameLabel')" :error="name !== '' ? nameError : ''">
        <Input ref="nameInput" v-model="name" size="sm" :placeholder="t('settings.devices.namePlaceholder')" :disabled="busy || testing" :error="name !== '' && nameError !== ''" autocomplete="off" spellcheck="false" @update:model-value="clearResult" />
      </Field>
      <Field :label="t('settings.devices.targetLabel')" :error="targetTouched ? targetError : ''" :hint="t('settings.devices.targetHint')">
        <Input v-model="host" size="sm" :placeholder="t('settings.devices.targetPlaceholder')" :disabled="busy || testing" :error="targetTouched && targetError !== ''" autocomplete="off" autocapitalize="off" spellcheck="false" @update:model-value="targetTouched = true; clearResult()" />
      </Field>
      <Field :label="t('settings.devices.identityLabel')" :hint="t('settings.devices.identityHint')">
        <div class="re-input-row">
          <Input v-model="identityFile" size="sm" placeholder="~/.ssh/id_ed25519" :disabled="busy || testing" autocomplete="off" autocapitalize="off" spellcheck="false" @update:model-value="clearResult" />
          <Button v-if="pickIdentityFile" class="re-browse" variant="secondary" size="sm" :disabled="busy || testing" @click="browseIdentityFile">{{ t('settings.devices.identityBrowse') }}</Button>
        </div>
      </Field>

      <div class="re-advanced">
        <button type="button" class="re-advanced-toggle" :aria-expanded="advancedOpen" @click="advancedOpen = !advancedOpen">
          <Icon :name="advancedOpen ? 'chevron-down' : 'chevron-right'" size="sm" />{{ t('settings.devices.advanced') }}
        </button>
        <div v-if="advancedOpen" class="re-advanced-body">
          <Field :label="t('settings.devices.binLabel')" :hint="t('settings.devices.binHint')">
            <Input v-model="remoteBin" size="sm" placeholder="~/.kimi-code/bin/kimi" :disabled="busy || testing" autocomplete="off" autocapitalize="off" spellcheck="false" @update:model-value="clearResult" />
          </Field>
        </div>
      </div>

      <div class="re-foot" :class="{ 're-foot--result': testState }">
        <DeviceTestResult
          v-if="testState"
          :state="testState"
          :endpoint="draftDefinition().host"
          :failure="testFailure?.failure"
          :reason="testFailure?.reason"
          :hint="testFailure?.hint"
          :detail="testFailure?.detail"
        />
        <Banner v-if="error" variant="danger" role="alert">{{ error }}</Banner>
        <div class="re-foot-actions">
          <Button v-if="editing && original" variant="danger" size="sm" :disabled="busy || testing" @click="remove(original)">{{ t('settings.devices.delete') }}</Button>
          <span class="re-spacer" />
          <Button variant="secondary" size="sm" :disabled="busy" @click="cancel">{{ t('common.cancel') }}</Button>
          <Button v-if="testState === 'failed'" class="re-save-anyway" variant="secondary" size="sm" :disabled="!canSubmit" @click="saveAnyway">{{ t('settings.devices.saveAnyway') }}</Button>
          <Button class="re-save" variant="primary" size="sm" :loading="busy || testing" :disabled="!canSubmit || testing" @click="save">{{ t(testState === 'failed' ? 'settings.devices.retry' : 'settings.devices.save') }}</Button>
        </div>
      </div>
    </template>

    <section v-else-if="showHostPicker" class="re-hosts" :aria-label="t('settings.devices.sshHostsTitle')">
      <div v-if="sshHosts === null && sshHostsLoading" class="settings-loading" role="status"><Spinner size="md" /></div>
      <p v-else-if="sshHostsFailed" class="re-hosts-note">{{ t('settings.devices.sshHostsFailed') }}</p>
      <div v-else-if="detectedHosts.length > 0" class="settings-group re-hosts-list" role="list">
        <div v-for="entry in detectedHosts" :key="entry.alias" class="re-host" role="listitem">
          <span class="re-host-copy">
            <span class="re-host-name">{{ entry.alias }}</span>
            <span v-if="hostTarget(entry) !== entry.alias" class="re-host-target" :title="hostTarget(entry)">{{ hostTarget(entry) }}</span>
          </span>
          <Button class="re-host-add" variant="secondary" size="xs" :loading="addingHost === entry.alias" :disabled="writeBlocked" @click="addHost(entry)">{{ t('settings.devices.addHost') }}</Button>
        </div>
      </div>
      <p v-else-if="sshHosts && !sshHosts.exists" class="re-hosts-note">{{ t('settings.devices.sshHostsMissing') }}</p>
      <p v-else-if="sshHosts && sshHosts.hosts.length === 0" class="re-hosts-note">{{ t('settings.devices.sshHostsEmpty') }}</p>
      <p v-else-if="sshHosts" class="re-hosts-note">{{ t('settings.devices.sshHostsAllAdded') }}</p>
      <Banner v-if="error" variant="danger" role="alert">{{ error }}</Banner>
    </section>
  </section>
</template>

<style scoped src="./settings-common.css"></style>

<style scoped>
.re-page { display: flex; flex-direction: column; gap: var(--space-4); }
.re-page-head {
  position: sticky;
  top: calc(-1 * var(--space-2));
  z-index: 5;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: calc(-1 * var(--space-2)) 0 0;
  padding: var(--space-2) 0;
  border-bottom: var(--p-hairline) solid var(--color-line);
  background: var(--color-bg);
}
.re-nav { margin-left: calc(-1 * var(--space-2)); }
.re-page-title { flex: 1; min-width: 0; overflow: hidden; color: var(--color-text); font-family: var(--font-ui); font-size: var(--text-base); font-weight: var(--weight-medium); text-overflow: ellipsis; white-space: nowrap; }
.re-input-row { display: flex; align-items: center; gap: var(--space-2); }
.re-input-row > :first-child { flex: 1; min-width: 0; }
.re-browse { flex: none; }
.re-hosts { display: flex; flex-direction: column; gap: var(--space-2); }
.re-hosts-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); min-height: 28px; }
.re-hosts-actions { display: flex; align-items: center; gap: var(--space-1); flex: none; }
.re-hosts-note { margin: 0; padding: var(--space-4); border-radius: var(--radius-xl); background: var(--color-surface); color: var(--color-text-faint); font-family: var(--font-ui); font-size: var(--text-xs); text-align: center; }
.re-page-hint { margin: 0; color: var(--color-text-faint); font-size: var(--text-xs); }
.re-host { display: flex; align-items: center; gap: var(--space-3); min-height: 44px; padding: var(--space-3) var(--space-4); transition: background var(--duration-fast) var(--ease-out); }
.re-host + .re-host { border-top: var(--p-hairline) solid var(--color-line); }
.re-host:hover { background: var(--color-hover); }
.re-host-copy { display: flex; flex: 1; align-items: baseline; gap: var(--space-3); min-width: 0; }
.re-host-name { overflow: hidden; color: var(--color-text); font-family: var(--font-ui); font-size: var(--text-sm); font-weight: var(--weight-option-label); text-overflow: ellipsis; white-space: nowrap; }
.re-host-target { overflow: hidden; color: var(--color-text-faint); font-size: var(--text-xs); text-overflow: ellipsis; white-space: nowrap; }
.re-host-add { flex: none; }
.re-advanced { display: flex; flex-direction: column; gap: var(--space-3); }
.re-advanced-toggle { display: inline-flex; align-items: center; gap: var(--space-1); align-self: flex-start; padding: 0; border: none; background: none; color: var(--color-text-muted); font-family: var(--font-ui); font-size: var(--text-sm); font-weight: var(--weight-medium); cursor: pointer; }
.re-advanced-toggle:hover { color: var(--color-text); }
.re-advanced-toggle:focus-visible { outline: none; border-radius: var(--radius-sm); box-shadow: var(--p-focus-ring); }
.re-advanced-body { display: flex; flex-direction: column; gap: var(--space-4); padding-left: var(--space-4); border-left: var(--p-hairline) solid var(--color-line); }
.re-foot {
  position: sticky;
  bottom: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-4);
  padding-bottom: var(--space-2);
  border-top: var(--p-hairline) solid var(--color-line);
  background: var(--color-bg);
  box-shadow: 0 var(--space-5) 0 var(--color-bg);
}
.re-foot--result { border-top: none; }
.re-foot-actions { display: flex; align-items: center; gap: var(--space-2); }
.re-spacer { flex: 1; }
</style>
