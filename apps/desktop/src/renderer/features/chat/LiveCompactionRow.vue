<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Tooltip } from '../../ui';
import ActivityNotice from './ActivityNotice.vue';
import ToolDisclosure from './tool-calls/ToolDisclosure.vue';

defineProps<{
  compacting: boolean;
  instruction?: string;
  startedAt?: number;
}>();

const emit = defineEmits<{ cancel: [] }>();
const { t } = useI18n();
</script>

<template>
  <div class="compact-divider compact-divider--live" :class="{ 'compact-divider--compacting': compacting }">
    <div
      v-if="compacting"
      class="lc-row"
      data-testid="live-compaction-bar"
      role="status"
    >
      <ToolDisclosure status="running" :expandable="false">
        <template #leading><Icon name="collapse" size="sm" /></template>
        <span class="tl-name">{{ t('conversation.compacting') }}</span>
        <ActivityNotice :started-at="startedAt" />
      </ToolDisclosure>
    </div>
    <div
      v-else
      class="lc-row"
      data-testid="scheduled-compaction-bar"
      role="status"
    >
      <ToolDisclosure status="suspended" :expandable="false">
        <template #leading><Icon name="clock" size="sm" /></template>
        <span class="tl-name">{{ t('composer.compactScheduled') }}</span>
        <span v-if="instruction" class="tl-faint" :title="instruction">{{ instruction }}</span>
        <template #trailing>
          <Tooltip :text="t('composer.cancelScheduledCompact')">
            <IconButton
              size="xs"
              :label="t('composer.cancelScheduledCompact')"
              @click.stop="emit('cancel')"
            >
              <Icon name="close" size="sm" />
            </IconButton>
          </Tooltip>
        </template>
      </ToolDisclosure>
    </div>
  </div>
</template>

<style scoped>
.lc-row {
  width: 100%;
  min-width: 0;
}
</style>
