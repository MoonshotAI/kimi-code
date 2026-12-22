<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, Menu, MenuItem } from '@moonshot-ai/app-ui';
import { modelsStore, sessionsStore } from '@moonshot-ai/app-client/stores';
import { useUiPlugins, type UiPluginAgentProfileEntry } from '@moonshot-ai/app-client/plugins';
import { useAnchoredMenu } from '../composables/useAnchoredMenu';

const { t } = useI18n();
const { agentProfiles, selectedAgentProfileKey } = useUiPlugins();

const menuRef = ref<InstanceType<typeof Menu> | null>(null);
const { open, menuStyle, toggleAnchored, close } = useAnchoredMenu(menuRef);

const visible = computed(
  () =>
    !sessionsStore().activeSessionId &&
    (agentProfiles?.value?.length ?? 0) > 0,
);

const activeProfile = computed<UiPluginAgentProfileEntry | null>(
  () =>
    agentProfiles?.value?.find((item) => item.key === selectedAgentProfileKey?.value) ??
    null,
);

const displayLabel = computed(
  () => activeProfile.value?.title ?? t('settings.plugins.agentProfileDefault'),
);

async function onToggle(event: MouseEvent): Promise<void> {
  await toggleAnchored(event, 'left');
}

function selectProfile(profile: UiPluginAgentProfileEntry | null): void {
  if (selectedAgentProfileKey) {
    selectedAgentProfileKey.value = profile ? profile.key : null;
  }
  if (profile?.defaultModel) {
    const exists = modelsStore().models.some((m) => m.id === profile.defaultModel);
    if (exists) {
      modelsStore().draftModel = profile.defaultModel;
    }
  }
  close();
}
</script>

<template>
  <div v-if="visible" class="cap-wrap">
    <button
      type="button"
      class="cap-pill"
      :class="{ 'is-custom': activeProfile !== null, open }"
      :aria-label="t('settings.plugins.agentProfileSelectLabel')"
      :aria-expanded="open"
      data-testid="composer-agent-profile-pill"
      @mousedown.prevent
      @click.stop="onToggle"
    >
      <Icon name="robot" size="sm" class="cap-icon" />
      <span class="cap-label">{{ displayLabel }}</span>
    </button>
    <Transition name="ui-menu-pop">
      <Menu
        v-if="open"
        ref="menuRef"
        class="ui-menu-floating cap-menu"
        :style="menuStyle"
        @click.stop
      >
        <MenuItem
          :active="activeProfile === null"
          role="menuitemradio"
          :aria-checked="activeProfile === null"
          @click="selectProfile(null)"
        >
          <span>{{ t('settings.plugins.agentProfileDefault') }}</span>
          <Icon v-if="activeProfile === null" name="check" size="sm" class="cap-check" />
        </MenuItem>
        <MenuItem
          v-for="profile in agentProfiles"
          :key="profile.key"
          :active="activeProfile?.key === profile.key"
          role="menuitemradio"
          :aria-checked="activeProfile?.key === profile.key"
          :data-agent-profile-option="profile.key"
          @click="selectProfile(profile)"
        >
          <span class="cap-item-info">
            <span class="cap-item-title">{{ profile.title }}</span>
            <span class="cap-item-sub">{{ profile.pluginDisplayName }}</span>
          </span>
          <Icon
            v-if="activeProfile?.key === profile.key"
            name="check"
            size="sm"
            class="cap-check"
          />
        </MenuItem>
      </Menu>
    </Transition>
  </div>
</template>

<style scoped>
.cap-wrap {
  display: inline-flex;
  align-items: center;
  flex: none;
}

.cap-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  height: 26px;
  padding: 0 var(--space-2);
  border-radius: var(--radius-full);
  border: var(--p-hairline) solid transparent;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  cursor: pointer;
}

.cap-pill:hover,
.cap-pill.open {
  background: var(--color-hover);
  color: var(--color-text);
}

.cap-pill.is-custom {
  border-color: var(--color-line);
  background: var(--color-surface-sunken);
  color: var(--color-accent);
}

.cap-icon {
  flex: none;
}

.cap-label {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cap-item-info {
  display: flex;
  flex-direction: column;
  gap: var(--space-05);
  min-width: 0;
  flex: 1;
}

.cap-item-title {
  font-size: var(--text-sm);
  color: var(--color-text);
}

.cap-item-sub {
  font-size: var(--text-xs);
  color: var(--color-text-faint);
}

.cap-check {
  color: var(--color-accent);
  flex: none;
}
</style>
