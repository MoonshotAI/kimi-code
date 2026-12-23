<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import { Markdown } from '@moonshot-ai/app-markdown';
import { OpenThreadLinkKey } from '@moonshot-ai/app-core/contracts';
import type { ProjectMessageTurnData } from '@moonshot-ai/app-core/client/types';
import { projectsStore, sessionsStore } from '@moonshot-ai/app-client/stores';
import MessageTime from './MessageTime.vue';
import { parseProjectThreadTurnReport } from './projectThreadReport';

const props = defineProps<{
  text: string;
  message?: ProjectMessageTurnData;
  turnId?: string;
  createdAt?: string;
}>();

const { t } = useI18n();
const resolveOpenThreadLink = inject(OpenThreadLinkKey, undefined);

const expanded = ref(false);

const fromAgentId = computed(() => props.message?.fromAgentId ?? '');
const isFromCoordinator = computed(() => fromAgentId.value === 'main' || fromAgentId.value === '');
const isForwarded = computed(() => props.message?.forwarded === true);
const isPending = computed(() => props.message?.pending === true);

const resolvedThreadTitle = computed(() => {
  if (isFromCoordinator.value) return '';
  const sid = sessionsStore().activeSessionId ?? undefined;
  const found = projectsStore().threadsFor(sid).find((th) => th.id === fromAgentId.value);
  return found?.title ?? props.message?.fromLabel ?? fromAgentId.value;
});

const senderLabel = computed(() => {
  if (isForwarded.value) return t('projects.messages.forwardedFromUser');
  return isFromCoordinator.value
    ? t('projects.messages.fromCoordinator')
    : t('projects.messages.fromThread', { name: resolvedThreadTitle.value });
});

const canOpenSender = computed(
  () => !isFromCoordinator.value && !isForwarded.value && resolveOpenThreadLink?.() !== undefined,
);

const isSteer = computed(() => props.message?.delivery === 'steer');

const parsedPayload = computed(() => {
  let raw = props.text ?? '';
  let inlineNote: string | undefined;
  raw = raw.replace(/^\[(?:Forwarded from User via Coordinator|(?:Message|Steer)\s+from)[^\]]*\]\s*/i, '');
  const noteMatch = /^\[Coordinator note:\s*([\s\S]*?)\]\s*/i.exec(raw);
  if (noteMatch) {
    inlineNote = noteMatch[1]?.trim();
    raw = raw.slice(noteMatch[0].length);
  }
  return {
    body: raw.trim(),
    note: props.message?.note?.trim() || inlineNote,
  };
});

const threadReport = computed(() =>
  isForwarded.value ? undefined : parseProjectThreadTurnReport(parsedPayload.value.body, fromAgentId.value),
);
const threadReportHeadline = computed(() => {
  const report = threadReport.value;
  if (report === undefined) return '';
  return t('projects.messages.threadTurnFinished', {
    name: report.title,
    id: report.threadId,
    status: t(`projects.thread.status.${report.status}`),
  });
});
const bodyText = computed(() => threadReport.value?.rest ?? parsedPayload.value.body);
const coordinatorNote = computed(() => parsedPayload.value.note);

const summaryText = computed(() => {
  if (props.message?.summary && props.message.summary.trim().length > 0) {
    return props.message.summary.trim();
  }
  if (threadReportHeadline.value) return threadReportHeadline.value;
  const firstLine = bodyText.value.split('\n').find((line) => line.trim().length > 0) ?? '';
  return firstLine.replace(/^#+\s*/, '').trim();
});

function openSender(): void {
  if (!canOpenSender.value) return;
  resolveOpenThreadLink?.()?.(fromAgentId.value);
}
</script>

<template>
  <div
    class="pms-strip"
    :class="{
      open: expanded,
      'pms-strip--forwarded': isForwarded,
      'pms-strip--pending': isPending,
      'turn-anchor': !!turnId,
    }"
    :data-turn-id="turnId"
    role="note"
  >
    <div
      class="pms-head"
      role="button"
      tabindex="0"
      :aria-expanded="expanded"
      @click="expanded = !expanded"
      @keydown.enter.prevent="expanded = !expanded"
      @keydown.space.prevent="expanded = !expanded"
    >
      <span class="pms-icon" aria-hidden="true">
        <Icon :name="isForwarded ? 'redo' : isFromCoordinator ? 'message' : 'side-chat'" size="sm" />
      </span>
      <button
        v-if="canOpenSender"
        type="button"
        class="pms-sender pms-sender-link"
        @click.stop="openSender"
      >
        {{ senderLabel }}
      </button>
      <span v-else class="pms-sender">{{ senderLabel }}</span>
      <span v-if="isForwarded" class="pms-forwarded">{{ t('projects.messages.forwardedBadge') }}</span>
      <span v-if="isSteer" class="pms-steer">{{ t('projects.messages.steerBadge') }}</span>
      <span v-if="isPending" class="pms-pending">{{ t('projects.messages.pendingBadge') }}</span>
      <span v-if="summaryText" class="pms-summary">{{ summaryText }}</span>
      <span class="pms-tail">
        <MessageTime v-if="createdAt" :time="createdAt" class="pms-time" />
        <Icon name="chevron-right" size="sm" class="pms-chevron" aria-hidden="true" />
      </span>
    </div>

    <div class="pms-body-wrap" :class="{ open: expanded }" :inert="!expanded">
      <div class="pms-body-inner">
        <div class="pms-body">
          <div v-if="coordinatorNote" class="pms-note">
            {{ t('projects.messages.coordinatorNote', { note: coordinatorNote }) }}
          </div>
          <div v-if="threadReportHeadline" class="pms-report">{{ threadReportHeadline }}</div>
          <Markdown :text="bodyText" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pms-strip {
  width: 100%;
  margin: var(--space-1-5) 0;
  border-radius: var(--radius-lg);
  background: var(--color-fill-1);
  transition: background var(--duration-fast) var(--ease-out);
}
.pms-strip:hover {
  background: var(--color-fill-2);
}
.pms-strip--forwarded {
  background: var(--color-accent-soft);
  box-shadow: inset 3px 0 0 var(--color-accent);
}
.pms-strip--forwarded:hover {
  background: var(--color-accent-soft);
}
.pms-strip--forwarded .pms-icon,
.pms-strip--forwarded .pms-sender {
  color: var(--color-accent);
}
.pms-strip--pending {
  outline: var(--p-hairline) dashed var(--color-line-strong);
}
.pms-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  cursor: pointer;
  user-select: none;
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  line-height: 1.4;
}
.pms-icon {
  display: inline-flex;
  align-items: center;
  color: var(--color-text-faint);
  flex: none;
}
.pms-sender {
  flex: none;
  font-weight: var(--weight-medium);
  color: var(--color-text-muted);
}
.pms-sender-link {
  border: none;
  background: transparent;
  padding: 0;
  font: inherit;
  cursor: pointer;
  color: var(--color-text);
  transition: color var(--duration-fast) var(--ease-out);
}
.pms-sender-link:hover {
  color: var(--color-accent);
  text-decoration: underline;
}
.pms-forwarded {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-full);
  background: var(--color-surface);
  color: var(--color-accent);
  font-size: var(--text-2xs);
  font-weight: var(--weight-semibold);
  line-height: 1.6;
}
.pms-steer {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-full);
  background: var(--color-warning-soft);
  color: var(--color-warning);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  line-height: 1.6;
}
.pms-pending {
  flex: none;
  padding: 0 var(--space-1-5);
  border-radius: var(--radius-full);
  background: var(--color-fill-2);
  color: var(--color-text-muted);
  font-size: var(--text-2xs);
  font-weight: var(--weight-medium);
  line-height: 1.6;
}
.pms-summary {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-muted);
}
.pms-tail {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1-5);
  color: var(--color-text-faint);
}
.pms-time {
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
}
.pms-chevron {
  transition: transform var(--duration-base) var(--ease-out);
}
.pms-strip.open .pms-chevron {
  transform: rotate(90deg);
}
.pms-body-wrap {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows var(--duration-base) var(--ease-out);
}
.pms-body-wrap.open {
  grid-template-rows: 1fr;
}
.pms-body-inner {
  overflow: hidden;
  min-height: 0;
}
.pms-body {
  padding: 0 var(--space-3) var(--space-3);
  color: var(--color-text);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
}
.pms-note {
  margin-bottom: var(--space-2);
  padding: var(--space-1-5) var(--space-2);
  border-radius: var(--radius-md);
  background: var(--color-surface);
  color: var(--color-text-muted);
  font-size: var(--text-xs);
}
.pms-report {
  margin-bottom: var(--space-2);
  color: var(--color-text-muted);
  font-size: var(--text-sm);
}
@media (prefers-reduced-motion: reduce) {
  .pms-chevron,
  .pms-body-wrap {
    transition: none;
  }
}
</style>
