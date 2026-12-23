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
const delivery = computed(() => (str(args.value.delivery) === 'steer' ? 'steer' : 'turn'));
const summary = computed(() => str(args.value.summary) ?? '');
const note = computed(() => str(args.value.note) ?? '');

const targetTitle = computed(() => {
  const sid = sessionsStore().activeSessionId ?? undefined;
  const found = projectsStore().threadsFor(sid).find((th) => th.id === targetId.value);
  return found?.title ?? targetId.value;
});

const canOpenTarget = computed(
  () => targetId.value.length > 0 && resolveOpenThreadLink?.() !== undefined,
);

const previewLine = computed(() => {
  if (note.value) return t('projects.messages.coordinatorNote', { note: note.value });
  return summary.value;
});

const detailBody = computed(() => {
  if (note.value) return note.value;
  return props.tool.resultText?.trim() ?? '';
});

const canExpand = computed(() => detailBody.value.length > 0);
const open = useHistoryState(`tool:${props.tool.id}:open`, false);

function openTarget(): void {
  if (!canOpenTarget.value) return;
  resolveOpenThreadLink?.()?.(targetId.value);
}
</script>

<template>
  <div class="fm-card">
    <ToolDisclosure
      :status="tool.status"
      :open="open"
      :expandable="canExpand"
      @toggle="open = !open"
    >
      <template #leading>
        <span class="fm-lead">
          <Icon name="redo" size="sm" />
        </span>
      </template>
      <span class="fm-badge">{{ t('projects.messages.forwardedBadge') }}</span>
      <span class="fm-arrow" aria-hidden="true">→</span>
      <button
        v-if="canOpenTarget"
        type="button"
        class="fm-target fm-target-link"
        @click.stop="openTarget"
      >
        {{ targetTitle }}
      </button>
      <span v-else class="fm-target">{{ targetTitle }}</span>
      <span v-if="delivery === 'steer'" class="fm-steer">{{ t('projects.messages.steerBadge') }}</span>
      <span v-if="previewLine && !open" class="tl-dim">{{ previewLine }}</span>
      <template #body>
        <ToolPanel v-if="detailBody" scroll>
          <div class="fm-body">
            <Markdown :text="detailBody" />
          </div>
        </ToolPanel>
      </template>
    </ToolDisclosure>
  </div>
</template>

<style scoped>
.fm-card {
  border-radius: var(--radius-md);
  background: var(--color-accent-soft);
  padding: 1px var(--space-2);
}
.fm-lead {
  display: inline-flex;
  align-items: center;
  color: var(--color-accent);
}
.fm-badge {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-full);
  background: var(--color-surface);
  color: var(--color-accent);
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  line-height: 1.5;
}
.fm-arrow {
  color: var(--color-accent);
  flex: none;
}
.fm-target {
  flex: none;
  font-weight: var(--weight-semibold);
  color: var(--color-text-strong);
}
.fm-target-link {
  border: none;
  background: transparent;
  padding: 0;
  font: inherit;
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-out);
}
.fm-target-link:hover {
  color: var(--color-accent);
  text-decoration: underline;
}
.fm-steer {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-full);
  background: var(--color-warning-soft);
  color: var(--color-warning);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  line-height: 1.5;
}
.fm-body {
  color: var(--color-text);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
}
</style>
