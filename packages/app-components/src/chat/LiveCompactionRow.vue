<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Spinner, Tooltip } from '@moonshot-ai/app-ui';
import ActivityNotice from './ActivityNotice.vue';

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
    <span
      v-if="compacting"
      class="cd-card cd-live"
      data-testid="live-compaction-bar"
      role="status"
    >
      <span class="cd-chip" aria-hidden="true">
        <Spinner size="xs" />
      </span>
      <span class="cd-body">
        <span class="cd-title">{{ t('conversation.compacting') }}</span>
        <ActivityNotice :started-at="startedAt" />
      </span>
    </span>
    <span
      v-else
      class="cd-card cd-scheduled"
      data-testid="scheduled-compaction-bar"
      role="status"
    >
      <span class="cd-chip" aria-hidden="true">
        <Icon name="clock" size="sm" />
      </span>
      <span class="cd-body">
        <span class="cd-title">{{ t('composer.compactScheduled') }}</span>
        <span v-if="instruction" class="cd-instruction" :title="instruction">
          · {{ instruction }}
        </span>
      </span>
      <Tooltip :text="t('composer.cancelScheduledCompact')">
        <IconButton
          class="cd-cancel"
          size="xs"
          :label="t('composer.cancelScheduledCompact')"
          @click.stop="emit('cancel')"
        >
          <Icon name="close" size="sm" />
        </IconButton>
      </Tooltip>
    </span>
  </div>
</template>
