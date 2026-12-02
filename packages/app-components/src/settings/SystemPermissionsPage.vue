<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import {
  useSystemPermissions,
  type SystemPermissionAction,
  type SystemPermissionId,
  type SystemPermissionItem,
  type SystemPermissionStatus,
} from '@moonshot-ai/app-client/composables';
import { Badge, Button, Icon } from '@moonshot-ai/app-ui';
import type { IconName } from '@moonshot-ai/app-ui/icons';
import SettingsSubpage from './SettingsSubpage.vue';

defineProps<{ parentTitle: string }>();
const emit = defineEmits<{ back: [] }>();

const { t } = useI18n();
const { items, busyId, error, request, openSettings } = useSystemPermissions();

const PERMISSION_ICONS: Record<SystemPermissionId, IconName> = {
  localNetwork: 'globe',
  screenRecording: 'screenshot',
};

const STATUS_LABEL_KEYS: Record<SystemPermissionStatus, string> = {
  granted: 'settings.systemPermissions.status.granted',
  denied: 'settings.systemPermissions.status.denied',
  restricted: 'settings.systemPermissions.status.restricted',
  'not-determined': 'settings.systemPermissions.status.notDetermined',
  unknown: 'settings.systemPermissions.status.unknown',
};

const ACTION_LABEL_KEYS: Record<Exclude<SystemPermissionAction, 'none'>, string> = {
  check: 'settings.systemPermissions.checkPermission',
  request: 'settings.systemPermissions.request',
  'open-settings': 'settings.systemPermissions.openSettings',
};

function badgeVariant(status: SystemPermissionStatus): 'success' | 'danger' | 'warning' | 'neutral' {
  if (status === 'granted') return 'success';
  if (status === 'denied') return 'danger';
  if (status === 'restricted') return 'warning';
  return 'neutral';
}

function extraHintKey(item: SystemPermissionItem): string | null {
  if (item.status === 'restricted') return 'settings.systemPermissions.restrictedHint';
  if (item.id === 'screenRecording' && item.requiresRestart === true) {
    return 'settings.systemPermissions.screenRecordingRestartHint';
  }
  return null;
}

function onAction(item: SystemPermissionItem): void {
  if (item.action === 'open-settings') void openSettings(item.id);
  else if (item.action !== 'none') void request(item.id);
}
</script>

<template>
  <SettingsSubpage
    :parent-title="parentTitle"
    :title="t('settings.systemPermissions.title')"
    :description="t('settings.systemPermissions.description')"
    fit
    @back="emit('back')"
  >
    <div class="sp-sections">
      <p v-if="error !== null" class="sp-error" role="alert">
        {{ t(error === 'load-failed' ? 'settings.systemPermissions.loadFailed' : 'settings.systemPermissions.actionFailed') }}
      </p>
      <div class="settings-group">
        <div v-for="item in items" :key="item.id" class="row sp-row" :data-permission-id="item.id">
          <span class="sp-icon" aria-hidden="true">
            <Icon :name="PERMISSION_ICONS[item.id]" size="md" />
          </span>
          <div class="sp-info">
            <span class="sp-title">{{ t(`settings.systemPermissions.items.${item.id}.title`) }}</span>
            <p class="sp-desc">{{ t(`settings.systemPermissions.items.${item.id}.description`) }}</p>
            <p v-if="extraHintKey(item)" class="sp-note">{{ t(extraHintKey(item)!) }}</p>
          </div>
          <div class="sp-actions">
            <Badge
              v-if="item.status !== null"
              :variant="badgeVariant(item.status)"
              :dot="item.status === 'granted' || item.status === 'denied'"
              size="sm"
            >
              {{ t(STATUS_LABEL_KEYS[item.status]) }}
            </Badge>
            <Button
              v-if="item.action !== 'none'"
              size="xs"
              :variant="item.action === 'open-settings' ? 'secondary' : 'primary'"
              :loading="busyId === item.id"
              :disabled="busyId !== null"
              @click="onAction(item)"
            >
              {{ t(ACTION_LABEL_KEYS[item.action]) }}
            </Button>
          </div>
        </div>
      </div>
    </div>
  </SettingsSubpage>
</template>

<style scoped src="./settings-common.css"></style>

<style scoped>
.sp-sections {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.sp-row {
  align-items: flex-start;
}
.sp-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-md);
  background: var(--color-surface-sunken);
  color: var(--color-text-muted);
}
.sp-info {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}
.sp-title {
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-option-label);
  line-height: var(--leading-normal);
  color: var(--color-text);
}
.sp-desc,
.sp-note {
  margin: 0;
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  overflow-wrap: anywhere;
}
.sp-desc {
  color: var(--color-text-muted);
}
.sp-note {
  color: var(--color-text-faint);
}
.sp-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  max-width: 48%;
}
.sp-error {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--color-danger);
}
@media (max-width: 720px) {
  .sp-row {
    flex-wrap: wrap;
  }
  .sp-actions {
    width: 100%;
    max-width: none;
    padding-left: 44px;
    justify-content: flex-start;
  }
}
</style>
