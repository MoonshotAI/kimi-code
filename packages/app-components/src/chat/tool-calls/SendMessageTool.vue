<script setup lang="ts">
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import { Markdown } from '@moonshot-ai/app-markdown';
import { OpenThreadLinkKey } from '@moonshot-ai/app-core/contracts';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { projectsStore, sessionsStore } from '@moonshot-ai/app-client/stores';
import { useHistoryState } from '../historyState';
import { parseArgRecord, str } from './toolArgs';
import ToolDisclosure from './ToolDisclosure.vue';
import ToolPanel from './ToolPanel.vue';

const props = withDefaults(defineProps<{ tool: ToolCall; mobile?: boolean }>(), { mobile: false });

const { t } = useI18n();
const resolveOpenThreadLink = inject(OpenThreadLinkKey, undefined);

const args = computed(() => parseArgRecord(props.tool.arg) ?? {});
const targetId = computed(() => str(args.value.to) ?? '');
const isToCoordinator = computed(() => targetId.value === 'coordinator' || targetId.value === 'main');
const delivery = computed(() => (str(args.value.delivery) === 'steer' ? 'steer' : 'turn'));
const summary = computed(() => str(args.value.summary) ?? '');
const body = computed(() => str(args.value.message) ?? '');

const targetTitle = computed(() => {
  if (isToCoordinator.value) return t('projects.messages.toCoordinator');
  const sid = sessionsStore().activeSessionId ?? undefined;
  const found = projectsStore().threadsFor(sid).find((th) => th.id === targetId.value);
  return found?.title ?? targetId.value;
});

const canOpenTarget = computed(
  () => !isToCoordinator.value && targetId.value.length > 0 && resolveOpenThreadLink?.() !== undefined,
);

const previewLine = computed(() => {
  if (summary.value) return summary.value;
  return body.value.split('\n').find((line) => line.trim().length > 0)?.trim() ?? '';
});

const canExpand = computed(() => body.value.length > 0);
const open = useHistoryState(`tool:${props.tool.id}:open`, false);

function openTarget(): void {
  if (!canOpenTarget.value) return;
  resolveOpenThreadLink?.()?.(targetId.value);
}
</script>

<template>
  <ToolDisclosure
    :status="tool.status"
    :open="open"
    :expandable="canExpand"
    @toggle="open = !open"
  >
    <template #leading><Icon name="send" size="sm" /></template>
    <span class="sm-arrow" aria-hidden="true">→</span>
    <button
      v-if="canOpenTarget"
      type="button"
      class="sm-target sm-target-link"
      @click.stop="openTarget"
    >
      {{ targetTitle }}
    </button>
    <span v-else class="sm-target">{{ targetTitle }}</span>
    <span v-if="delivery === 'steer'" class="sm-steer">{{ t('projects.messages.steerBadge') }}</span>
    <span v-if="previewLine && !open" class="tl-dim">{{ previewLine }}</span>
    <template #body>
      <ToolPanel v-if="body" scroll>
        <div class="sm-body">
          <Markdown :text="body" />
        </div>
      </ToolPanel>
    </template>
  </ToolDisclosure>
</template>

<style scoped>
.sm-arrow {
  color: var(--color-text-faint);
  flex: none;
}
.sm-target {
  flex: none;
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.sm-target-link {
  border: none;
  background: transparent;
  padding: 0;
  font: inherit;
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-out);
}
.sm-target-link:hover {
  color: var(--color-accent);
  text-decoration: underline;
}
.sm-steer {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-full);
  background: var(--color-warning-soft);
  color: var(--color-warning);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  line-height: 1.5;
}
.sm-body {
  color: var(--color-text);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
}
</style>
