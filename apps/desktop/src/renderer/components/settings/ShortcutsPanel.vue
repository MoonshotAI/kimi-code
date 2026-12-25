<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, IconButton, Kbd } from '../../ui';
import { bindingKeyNames, formatShortcutText, hasDesktopBridge, isApplePlatform } from '../../core/lib';
import {
  bindingFromEvent,
  findConflict,
  isAcceleratorExpressible,
  isHardcodedBinding,
  isHardcodedFindBinding,
  isHistoryNavigationAction,
  isReservedBinding,
  isValidBinding,
  isValidMenuBinding,
  MENU_SYNCED_ACTIONS,
  OS_GLOBAL_ACTIONS,
  SHORTCUT_ACTIONS,
  shortcutActionById,
  type ShortcutAction,
} from '../../lib/keymap';
import {
  isShortcutCustomized,
  osGlobalFailures,
  resetAllShortcutBindings,
  resetShortcutBinding,
  resolvedBinding,
  setShortcutBinding,
  setGlobalShortcutRecording,
  useShortcutOverrides,
} from '../../composables/useShortcuts';
import { InlineNotice, SettingsRow, SettingsSection, type SettingsRowVariant } from '../../features/settings/ui';
import { splitSearchMatches, type HighlightMatchSegment } from '../../lib/highlightMatch';
import { track } from '../../lib/track';
import { isDebugModeEnabled } from '../../client/lib/trace';
import type { ShortcutActionId } from '../../../shared/action-ids';

const { t } = useI18n();
const props = defineProps<{ initialAction?: ShortcutActionId }>();
const overrides = useShortcutOverrides();
const screenshotSupported = (
  window as { kimiDesktop?: { isScreenshotSupported?: () => boolean } }
).kimiDesktop?.isScreenshotSupported?.() === true;
const desktopBridge = hasDesktopBridge();

const initialAction = props.initialAction ? shortcutActionById(props.initialAction) : undefined;
const query = ref(initialAction ? t(initialAction.labelKey) : '');
const recordingId = ref<ShortcutActionId | null>(null);
const recordError = ref<string | null>(null);
const rowError = ref<{ id: string; message: string } | null>(null);
const liveKeys = ref<string[]>([]);
const saving = ref(false);

function modifierKeysOf(e: KeyboardEvent): string[] {
  const isApple = isApplePlatform();
  const keys: string[] = [];
  if (isApple && e.ctrlKey) keys.push('ctrl');
  if (e.altKey) keys.push('alt');
  if (e.shiftKey) keys.push('shift');
  if (isApple ? e.metaKey : e.ctrlKey) keys.push('mod');
  return keys;
}

function matchesQuery(action: ShortcutAction, q: string): boolean {
  if (q === '') return true;
  if (t(action.labelKey).toLowerCase().includes(q)) return true;
  if (t(action.descKey).toLowerCase().includes(q)) return true;
  const binding = resolvedBinding(action.id);
  return binding !== null && formatShortcutText(binding).join(' ').toLowerCase().includes(q);
}

const filteredActions = computed(() => {
  const q = query.value.trim().toLowerCase();
  return SHORTCUT_ACTIONS.filter((action) =>
    (action.id !== 'captureScreenshot' || screenshotSupported) &&
    (action.id !== 'toggleDebugContext' || isDebugModeEnabled()) &&
    (!isHistoryNavigationAction(action.id) || desktopBridge) &&
    matchesQuery(action, q));
});

function bindingKeys(id: string): string[] {
  const binding = resolvedBinding(id);
  return binding === null ? [] : bindingKeyNames(binding);
}

function startRecording(action: ShortcutAction): void {
  recordingId.value = action.id;
  recordError.value = null;
  rowError.value = null;
  liveKeys.value = [];
  setMenuSuspended(true);
  void setGlobalShortcutRecording(true);
}

function stopRecording(): void {
  recordingId.value = null;
  recordError.value = null;
  liveKeys.value = [];
  setMenuSuspended(false);
  void setGlobalShortcutRecording(false);
}

interface MenuSuspendBridge {
  setMenuSuspended?: (suspended: boolean) => void;
}

function setMenuSuspended(suspended: boolean): void {
  (window as { kimiDesktop?: MenuSuspendBridge }).kimiDesktop?.setMenuSuspended?.(suspended);
}

async function finishOsGlobalRecording(
  id: ShortcutActionId,
): Promise<boolean> {
  saving.value = true;
  recordingId.value = null;
  await setGlobalShortcutRecording(false);
  saving.value = false;
  recordError.value = null;
  liveKeys.value = [];
  setMenuSuspended(false);
  if (rowError.value?.id === id) rowError.value = null;
  return !osGlobalFailures[id];
}

function osGlobalFailureMessage(id: string): string {
  const reason = osGlobalFailures[id];
  if (reason === 'channel-disabled') return t('shortcuts.channelDisabled');
  if (reason === 'invalid') return t('shortcuts.invalid');
  return t('shortcuts.globalTaken');
}

interface RowNotice {
  tone: 'warning' | 'error';
  message: string;
}

function rowNotice(id: ShortcutActionId): RowNotice | null {
  if (rowError.value?.id === id) return { tone: 'error', message: rowError.value.message };
  if (recordingId.value === id && recordError.value !== null) {
    return { tone: 'error', message: recordError.value };
  }
  const reason = osGlobalFailures[id];
  if (reason === undefined) return null;
  return {
    tone: reason === 'channel-disabled' ? 'warning' : 'error',
    message: osGlobalFailureMessage(id),
  };
}

interface ShortcutRowModel {
  action: ShortcutAction;
  variant: SettingsRowVariant;
  notice: RowNotice | null;
  keys: string[];
  customized: boolean;
  bound: boolean;
  recording: boolean;
  titleSegments: HighlightMatchSegment[];
  descSegments: HighlightMatchSegment[];
}

const rows = computed<ShortcutRowModel[]>(() =>
  filteredActions.value.map((action) => {
    const notice = rowNotice(action.id);
    const variant: SettingsRowVariant =
      notice === null ? 'two-line' : notice.tone === 'warning' ? 'two-line-warning' : 'two-line-error';
    return {
      action,
      variant,
      notice,
      keys: bindingKeys(action.id),
      customized: isShortcutCustomized(action.id),
      bound: resolvedBinding(action.id) !== null,
      recording: recordingId.value === action.id,
      titleSegments: splitSearchMatches(t(action.labelKey), query.value),
      descSegments: splitSearchMatches(t(action.descKey), query.value),
    };
  }),
);

function onRecordKeydown(e: KeyboardEvent): void {
  const id = recordingId.value;
  if (id === null) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    stopRecording();
    return;
  }
  const action = shortcutActionById(id);
  if (action === undefined) {
    stopRecording();
    return;
  }
  if (typeof e.getModifierState === 'function' && e.getModifierState('AltGraph')) {
    recordError.value = t('shortcuts.invalid');
    liveKeys.value = [];
    return;
  }
  const binding = bindingFromEvent(e);
  if (binding === null) {
    liveKeys.value = modifierKeysOf(e);
    return;
  }
  const menuBacked = MENU_SYNCED_ACTIONS.includes(id);
  if (!isValidBinding(binding, action.scope) || (menuBacked && !isValidMenuBinding(binding))) {
    recordError.value = t('shortcuts.invalid');
    liveKeys.value = [];
    return;
  }
  if (OS_GLOBAL_ACTIONS.includes(id) && (!isValidMenuBinding(binding) || !isAcceleratorExpressible(binding))) {
    recordError.value = t('shortcuts.notGlobal');
    liveKeys.value = [];
    return;
  }
  if (isReservedBinding(binding, id)) {
    recordError.value = t('shortcuts.reserved');
    liveKeys.value = [];
    return;
  }
  if (isHardcodedBinding(binding)) {
    recordError.value = t('shortcuts.reservedSteer');
    liveKeys.value = [];
    return;
  }
  if (isHardcodedFindBinding(binding)) {
    recordError.value = t('shortcuts.reservedFind');
    liveKeys.value = [];
    return;
  }
  const conflictId = findConflict(overrides, action.scope, binding, id);
  if (conflictId !== null) {
    const other = shortcutActionById(conflictId);
    recordError.value = t('shortcuts.conflict', { action: other === undefined ? conflictId : t(other.labelKey) });
    liveKeys.value = [];
    return;
  }
  setShortcutBinding(id, binding);
  if (OS_GLOBAL_ACTIONS.includes(id)) {
    void finishOsGlobalRecording(id).then((ok) => {
      if (ok) track('shortcut_binding_changed', { action: id, op: 'assign' });
    });
    return;
  }
  track('shortcut_binding_changed', { action: id, op: 'assign' });
  stopRecording();
}

onMounted(() => document.addEventListener('keydown', onRecordKeydown, true));
onUnmounted(() => document.removeEventListener('keydown', onRecordKeydown, true));

function onReset(action: ShortcutAction): void {
  if (action.defaultBinding !== null) {
    const remaining = { ...overrides };
    delete remaining[action.id];
    const restored = [action.defaultBinding, ...(action.extraBindings ?? [])];
    for (const candidate of restored) {
      const conflictId = findConflict(remaining, action.scope, candidate, action.id);
      if (conflictId !== null) {
        const other = shortcutActionById(conflictId);
        rowError.value = {
          id: action.id,
          message: t('shortcuts.conflict', { action: other === undefined ? conflictId : t(other.labelKey) }),
        };
        return;
      }
    }
  }
  rowError.value = null;
  resetShortcutBinding(action.id);
  track('shortcut_binding_changed', { action: action.id, op: 'reset' });
}

function onClear(action: ShortcutAction): void {
  setShortcutBinding(action.id, null);
  track('shortcut_binding_changed', { action: action.id, op: 'clear' });
}

function onResetAll(): void {
  rowError.value = null;
  resetAllShortcutBindings();
  track('shortcut_binding_changed', { action: '*', op: 'reset_all' });
}

function onRecordKeyup(e: KeyboardEvent): void {
  if (recordingId.value === null) return;
  liveKeys.value = modifierKeysOf(e);
}

onMounted(() => document.addEventListener('keyup', onRecordKeyup, true));
onUnmounted(() => document.removeEventListener('keyup', onRecordKeyup, true));
function onVisibilityChange(): void {
  if (document.hidden && recordingId.value !== null) {
    stopRecording();
  }
}

onMounted(() => document.addEventListener('visibilitychange', onVisibilityChange));
onUnmounted(() => document.removeEventListener('visibilitychange', onVisibilityChange));
onUnmounted(() => {
  setMenuSuspended(false);
  void setGlobalShortcutRecording(false);
});
</script>

<template>
  <div class="sc-panel">
    <label class="sc-search">
      <Icon name="search" size="md" />
      <input v-model="query" type="search" :aria-label="t('shortcuts.searchPlaceholder')" :placeholder="t('shortcuts.searchPlaceholder')" />
    </label>

    <SettingsSection>
      <SettingsRow
        v-for="row in rows"
        :key="row.action.id"
        class="sc-row"
        :variant="row.variant"
      >
        <div class="sc-row__title">
          <template v-for="(segment, index) in row.titleSegments" :key="index">
            <mark v-if="segment.match" class="sc-match">{{ segment.text }}</mark>
            <template v-else>{{ segment.text }}</template>
          </template>
        </div>
        <InlineNotice v-if="row.notice" :tone="row.notice.tone" :data-tone="row.notice.tone">
          {{ row.notice.message }}
        </InlineNotice>
        <div v-else class="sc-row__hint">
          <template v-for="(segment, index) in row.descSegments" :key="index">
            <mark v-if="segment.match" class="sc-match">{{ segment.text }}</mark>
            <template v-else>{{ segment.text }}</template>
          </template>
        </div>
        <template #trail>
          <span v-if="row.recording" class="sc-recording">
            <span class="sc-record-box">
              <Kbd v-if="liveKeys.length > 0" :keys="liveKeys" />
              <span v-else class="sc-record-placeholder">{{ t('shortcuts.recording') }}</span>
            </span>
            <button type="button" class="sc-record-cancel" @click="stopRecording">
              {{ t('common.cancel') }}
            </button>
          </span>
          <template v-else>
            <Kbd v-if="row.keys.length > 0" :keys="row.keys" />
            <span v-else class="sc-unassigned">{{ t('shortcuts.unassigned') }}</span>
            <span class="sc-actions">
              <IconButton
                size="sm"
                :disabled="saving || recordingId !== null"
                :label="t('shortcuts.edit')"
                :tooltip="t('shortcuts.edit')"
                @click="startRecording(row.action)"
              >
                <Icon name="pencil" />
              </IconButton>
              <IconButton
                v-if="row.customized"
                size="sm"
                :disabled="saving || recordingId !== null"
                :label="t('shortcuts.reset')"
                :tooltip="t('shortcuts.reset')"
                @click="onReset(row.action)"
              >
                <Icon name="undo" />
              </IconButton>
              <IconButton
                v-else-if="row.bound"
                size="sm"
                :disabled="saving || recordingId !== null"
                :label="t('shortcuts.unassign')"
                :tooltip="t('shortcuts.unassign')"
                @click="onClear(row.action)"
              >
                <Icon name="trash" />
              </IconButton>
            </span>
          </template>
        </template>
      </SettingsRow>
    </SettingsSection>

    <div class="sc-footer">
      <Button variant="secondary" :disabled="saving || recordingId !== null" @click="onResetAll">
        <Icon name="undo" size="sm" />
        <span>{{ t('shortcuts.resetAll') }}</span>
      </Button>
    </div>
  </div>
</template>

<style scoped>
.sc-panel {
  display: flex;
  flex-direction: column;
  padding: 0 0 var(--space-4);
}
.sc-search {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  height: var(--space-8);
  padding: 0 var(--space-3) 0 var(--space-2);
  margin-bottom: var(--space-4);
  border: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-faint);
  font-size: var(--text-base);
  transition: border-color var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out);
}
.sc-search:focus-within {
  border-color: var(--color-accent);
  color: var(--color-text-muted);
}
.sc-search input {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  font: inherit;
  color: var(--color-text);
}
.sc-row__title {
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text);
}
.sc-row__hint {
  font-size: var(--text-xs);
  line-height: 18px;
  color: var(--color-text-faint);
}
.sc-match {
  background: transparent;
  color: var(--color-accent);
}
.sc-recording {
  display: inline-flex;
  align-items: center;
  gap: var(--space-3);
}
.sc-record-box {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  min-width: 148px;
  height: var(--space-8);
  padding: 0 var(--space-3);
  border: 1px solid var(--color-accent);
  border-radius: var(--radius-md);
  background: var(--color-hover);
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
}
.sc-record-placeholder {
  color: var(--color-text-faint);
}
.sc-record-cancel {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font: inherit;
  font-size: var(--text-base);
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
  transition: color var(--duration-base) var(--ease-out);
}
.sc-record-cancel:hover {
  color: var(--color-text);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.sc-record-cancel:focus-visible {
  outline: none;
  border-radius: var(--radius-xs);
  box-shadow: var(--p-focus-ring);
}
.sc-unassigned {
  font-size: var(--text-base);
  line-height: 20px;
  color: var(--color-text-faint);
}
.sc-actions {
  display: inline-flex;
  align-items: center;
  width: calc(var(--icon-button-sm) * 2);
  flex: none;
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-fast) var(--ease-out);
}
.sc-row:hover .sc-actions,
.sc-row:focus-within .sc-actions {
  opacity: 1;
  pointer-events: auto;
}
.sc-actions :deep(.kw-icon) {
  width: 18px;
  height: 18px;
}
.sc-footer {
  display: flex;
  justify-content: flex-start;
  padding-top: var(--space-4);
}
</style>
