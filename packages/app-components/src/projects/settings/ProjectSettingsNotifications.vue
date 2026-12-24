<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Link, Select, Switch } from '@moonshot-ai/app-ui';
import type { AppProjectNotificationSettings } from '@moonshot-ai/app-core/api';
import { notificationsStore } from '@moonshot-ai/app-client/stores';
import SettingsRow from './SettingsRow.vue';
import SettingsSection from './SettingsSection.vue';
import { useProjectSettings } from './context';

const DEFAULTS: AppProjectNotificationSettings = { enabled: true, coordinator: true, threads: 'needs_you' };

const { t } = useI18n();
const { project, overlay, patch, openAppSettings } = useProjectSettings();

const value = computed(() => overlay.value.notifications ?? project.value?.notifications ?? DEFAULTS);
const appOn = computed(() => notificationsStore().notifyEnabled && notificationsStore().notifyPermission !== 'denied');
const off = computed(() => !appOn.value || !value.value.enabled);
const options = computed(() => [
  { value: 'needs_you', label: t('projectSettings.notifications.needsYou') },
  { value: 'needs_you_or_finished', label: t('projectSettings.notifications.needsYouOrFinish') },
  { value: 'never', label: t('projectSettings.notifications.never') },
]);

function save(change: Partial<AppProjectNotificationSettings>): void {
  void patch({ notifications: { ...value.value, ...change } });
}
</script>

<template>
  <SettingsSection :title="t('projectSettings.notifications.title')">
    <p v-if="!appOn" class="app-off">
      {{ t('projectSettings.notifications.appOff') }}
      <Link @click="openAppSettings">{{ t('projectSettings.notifications.openAppSettings') }}</Link>
    </p>
    <div class="ps-group">
      <SettingsRow :label="t('projectSettings.notifications.notifyMe')" :dim="!appOn">
        <Switch
          :model-value="value.enabled"
          :disabled="!appOn"
          :label="t('projectSettings.notifications.notifyMe')"
          @update:model-value="save({ enabled: $event })"
        />
      </SettingsRow>
      <SettingsRow
        :label="t('projectSettings.notifications.coordinator')"
        :hint="t('projectSettings.notifications.coordinatorHint')"
        :dim="off"
      >
        <Switch
          :model-value="value.coordinator"
          :disabled="off"
          :label="t('projectSettings.notifications.coordinator')"
          @update:model-value="save({ coordinator: $event })"
        />
      </SettingsRow>
      <SettingsRow :label="t('projectSettings.notifications.threads')" :dim="off">
        <span class="threads">
          <Select
            size="sm"
            :model-value="value.threads"
            :options="options"
            :disabled="off"
            :aria-label="t('projectSettings.notifications.threads')"
            @update:model-value="save({ threads: $event as AppProjectNotificationSettings['threads'] })"
          />
        </span>
      </SettingsRow>
    </div>
  </SettingsSection>
</template>

<style scoped src="./settings.css"></style>
<style scoped>
.app-off { margin: 0 0 var(--space-3); line-height: 20px; color: var(--color-text-muted); }
.threads { width: 232px; }
</style>
