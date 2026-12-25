<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { openUpgrade } from '../../core/lib';
import { Button } from '../../ui';
import { SettingsRow, SettingsSection } from './ui';

const { t } = useI18n();
</script>

<template>
  <SettingsSection :title="t('settings.planUsage.title')">
    <SettingsRow
      variant="two-line"
      :label="t('settings.planUsage.freeTitle')"
      :description="t('settings.planUsage.freeHint')"
    >
      <template #trail>
        <Button variant="primary" size="md" @click="openUpgrade()">{{ t('login.upgradeNow') }}</Button>
      </template>
    </SettingsRow>
  </SettingsSection>
</template>
