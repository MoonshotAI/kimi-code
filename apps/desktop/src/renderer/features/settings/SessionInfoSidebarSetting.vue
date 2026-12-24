<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useContextInspector, useSessionInfoModuleLayout } from '../../core/composables';
import {
  defaultSessionInfoModuleOrder,
  isSessionInfoModuleHidden,
  mergeSessionInfoModuleOrder,
  moveSessionInfoModuleKey,
} from '../../core/lib/sessionInfoModules';
import { useUiPlugins } from '../../client/plugins';
import { Button, Icon, IconButton, Switch } from '../../ui';
import type { IconName } from '../../ui/icons/icons';

interface SessionInfoSettingRow {
  key: string;
  title: string;
  icon: IconName;
  enabled: boolean;
}

const { t } = useI18n();
const { sessionCards } = useUiPlugins();
const { contextInspectorEnabled, setContextInspectorEnabled } = useContextInspector();
const { layout, setOrder, setItemHidden, resetLayout } = useSessionInfoModuleLayout();

const rows = computed<SessionInfoSettingRow[]>(() => {
  const cards = sessionCards.value;
  const defaultOrder = defaultSessionInfoModuleOrder(cards.map(card => card.key));
  return mergeSessionInfoModuleOrder(layout.value.order, defaultOrder).flatMap((key): SessionInfoSettingRow[] => {
    if (key === 'folders') {
      return [{
        key,
        title: t('settings.sessionInfoFolders'),
        icon: 'folder-closed',
        enabled: !isSessionInfoModuleHidden(layout.value, key),
      }];
    }
    if (key === 'context') {
      return [{
        key,
        title: t('inspector.title'),
        icon: 'sliders',
        enabled: contextInspectorEnabled.value,
      }];
    }
    if (key === 'opened-tabs') {
      return [{
        key,
        title: t('header.sessionInfoOpenedTabs'),
        icon: 'list',
        enabled: !isSessionInfoModuleHidden(layout.value, key),
      }];
    }
    if (key === 'available-tabs') {
      return [{
        key,
        title: t('header.sessionInfoAvailableTabs'),
        icon: 'grid-dots',
        enabled: !isSessionInfoModuleHidden(layout.value, key),
      }];
    }
    const card = cards.find(item => `card:${item.key}` === key);
    return card === undefined
      ? []
      : [{
          key,
          title: card.title,
          icon: 'plugin',
          enabled: !isSessionInfoModuleHidden(layout.value, key),
        }];
  });
});

function moveRow(key: string, direction: 'up' | 'down'): void {
  setOrder(moveSessionInfoModuleKey(rows.value.map(row => row.key), key, direction));
}

function setRowEnabled(key: string, enabled: boolean): void {
  if (key === 'context') {
    setContextInspectorEnabled(enabled);
    return;
  }
  setItemHidden(key, !enabled);
}
</script>

<template>
  <section class="sec sis-setting" data-testid="session-info-sidebar-setting">
    <h3 class="sec-title">{{ t('settings.sessionInfoSidebar') }}</h3>
    <p class="sis-desc">{{ t('settings.sessionInfoSidebarDesc') }}</p>
    <div class="settings-group">
      <div
        v-for="(row, index) in rows"
        :key="row.key"
        class="row sis-row"
        :data-item-key="row.key"
      >
        <span class="rlabel sis-label">
          <Icon :name="row.icon" size="md" />
          <span class="sis-name">{{ row.title }}</span>
        </span>
        <span class="sis-controls">
          <span class="sis-movers">
            <IconButton
              size="xs"
              :label="t('settings.sessionInfoMoveUp')"
              :tooltip="t('settings.sessionInfoMoveUp')"
              :disabled="index === 0"
              :data-testid="`session-info-move-up-${row.key}`"
              @click="moveRow(row.key, 'up')"
            >
              <Icon name="arrow-up" size="sm" />
            </IconButton>
            <IconButton
              size="xs"
              :label="t('settings.sessionInfoMoveDown')"
              :tooltip="t('settings.sessionInfoMoveDown')"
              :disabled="index === rows.length - 1"
              :data-testid="`session-info-move-down-${row.key}`"
              @click="moveRow(row.key, 'down')"
            >
              <Icon name="arrow-down" size="sm" />
            </IconButton>
          </span>
          <Switch
            :model-value="row.enabled"
            :label="row.title"
            :data-testid="`session-info-switch-${row.key}`"
            @update:model-value="setRowEnabled(row.key, $event)"
          />
        </span>
      </div>
    </div>
    <div class="sis-footer">
      <Button variant="secondary" data-testid="session-info-layout-reset" @click="resetLayout">
        {{ t('settings.sessionInfoResetLayout') }}
      </Button>
    </div>
  </section>
</template>

<style scoped src="./settings-common.css"></style>
<style scoped>
.sis-desc {
  margin: calc(-1 * var(--space-2)) 0 var(--space-3);
  font-size: var(--text-xs);
  line-height: var(--leading-normal);
  color: var(--color-text-muted);
}
.sis-label {
  flex-direction: row;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.sis-label :deep(.kw-icon) {
  flex: none;
  color: var(--color-text-muted);
}
.sis-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sis-controls,
.sis-movers {
  display: inline-flex;
  align-items: center;
  flex: none;
}
.sis-movers {
  gap: var(--space-1);
  margin-right: var(--space-2);
}
.sis-footer {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--space-3);
}
</style>
