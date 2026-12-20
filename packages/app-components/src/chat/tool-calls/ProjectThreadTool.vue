<script setup lang="ts">
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import { Markdown } from '@moonshot-ai/app-markdown';
import { OpenThreadLinkKey } from '@moonshot-ai/app-core/contracts';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { effortLabel, normalizeToolName } from '@moonshot-ai/app-core/lib';
import { modelsStore, projectsStore, sessionsStore } from '@moonshot-ai/app-client/stores';
import { useHistoryState } from '../historyState';
import { parseArgRecord, str } from './toolArgs';
import ToolDisclosure from './ToolDisclosure.vue';
import ToolPanel from './ToolPanel.vue';

const props = withDefaults(defineProps<{ tool: ToolCall; mobile?: boolean }>(), { mobile: false });

const { t } = useI18n();
const resolveOpenThreadLink = inject(OpenThreadLinkKey, undefined);

const kind = computed(() => normalizeToolName(props.tool.name));
const args = computed(() => parseArgRecord(props.tool.arg) ?? {});

const parsedResult = computed<Record<string, unknown> | null>(() => {
  const raw = props.tool.resultText ?? props.tool.output?.join('\n');
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
});

function resolveModelLabel(modelId: string | undefined): string {
  if (!modelId) return '';
  const catalog = modelsStore().models;
  const found = catalog.find((m) => m.id === modelId || m.model === modelId);
  return found?.displayName || found?.model || modelId;
}

function resolveEffortText(thinking: string | undefined): string {
  if (!thinking || thinking === 'off') return '';
  return effortLabel(thinking);
}

const threadId = computed(() => {
  const fromArg = str(args.value.thread_id);
  if (fromArg) return fromArg;
  const res = parsedResult.value;
  if (res && typeof res.thread_id === 'string') return res.thread_id;
  if (res && typeof res.id === 'string') return res.id;
  return '';
});

const threadTitle = computed(() => {
  const fromArg = str(args.value.title);
  if (fromArg) return fromArg;
  if (threadId.value) {
    const sid = sessionsStore().activeSessionId ?? undefined;
    const found = projectsStore().threadsFor(sid).find((th) => th.id === threadId.value);
    if (found?.title) return found.title;
  }
  const res = parsedResult.value;
  if (res && typeof res.title === 'string') return res.title;
  return '';
});

const canOpenThread = computed(
  () => threadId.value.length > 0 && resolveOpenThreadLink?.() !== undefined,
);

const iconName = computed(() => {
  switch (kind.value) {
    case 'threadcreate':
      return 'plus';
    case 'threadconfigure':
      return 'sliders';
    case 'threadstop':
      return 'stop';
    case 'resolvethreadinteraction':
      return 'check';
    case 'listmodels':
      return 'model';
    default:
      return 'side-chat';
  }
});

const actionLabel = computed(() => {
  switch (kind.value) {
    case 'threadcreate':
      return t('projects.tools.threadCreate');
    case 'threadconfigure':
      return t('projects.tools.threadConfigure');
    case 'threadstop':
      return t('projects.tools.threadStop');
    case 'resolvethreadinteraction':
      return t('projects.tools.resolveInteraction');
    case 'listmodels':
      return t('projects.tools.listModels');
    default:
      return t('projects.tools.threadList');
  }
});

const metaSummary = computed(() => {
  const parts: string[] = [];
  if (kind.value === 'threadcreate' || kind.value === 'threadconfigure') {
    const model = resolveModelLabel(str(args.value.model));
    const effort = resolveEffortText(str(args.value.thinking));
    const role = str(args.value.role);
    if (role) parts.push(role);
    if (model) parts.push(model);
    if (effort) parts.push(effort);
  } else if (kind.value === 'threadstop') {
    const reason = str(args.value.reason);
    if (reason) parts.push(reason);
  } else if (kind.value === 'resolvethreadinteraction') {
    const decision = str(args.value.decision);
    if (decision === 'approve') parts.push(t('projects.tools.resolveDecisionApprove'));
    else if (decision === 'reject') parts.push(t('projects.tools.resolveDecisionReject'));
    else if (decision === 'answer') parts.push(t('projects.tools.resolveDecisionAnswer'));
    else if (decision === 'dismiss') parts.push(t('projects.tools.resolveDecisionDismiss'));
  }
  return parts.join(' · ');
});

const detailMarkdown = computed(() => {
  if (kind.value === 'threadcreate') return str(args.value.brief) ?? '';
  if (kind.value === 'resolvethreadinteraction') {
    return str(args.value.feedback) ?? str(args.value.answer) ?? '';
  }
  if (kind.value === 'threadconfigure') {
    return str(args.value.role_prompt) ?? '';
  }
  return '';
});

const canExpand = computed(() => detailMarkdown.value.length > 0);
const open = useHistoryState(`tool:${props.tool.id}:open`, false);

function openThread(): void {
  if (!canOpenThread.value) return;
  resolveOpenThreadLink?.()?.(threadId.value);
}
</script>

<template>
  <ToolDisclosure
    :status="tool.status"
    :open="open"
    :expandable="canExpand"
    @toggle="open = !open"
  >
    <template #leading><Icon :name="iconName" size="sm" /></template>
    <span class="tl-name">{{ actionLabel }}</span>
    <button
      v-if="threadTitle && canOpenThread"
      type="button"
      class="pt-link"
      @click.stop="openThread"
    >
      {{ threadTitle }}
    </button>
    <span v-else-if="threadTitle" class="pt-title">{{ threadTitle }}</span>
    <span v-if="metaSummary" class="tl-dim">{{ metaSummary }}</span>
    <template #body>
      <ToolPanel v-if="detailMarkdown" scroll>
        <div class="pt-detail">
          <Markdown :text="detailMarkdown" />
        </div>
      </ToolPanel>
    </template>
  </ToolDisclosure>
</template>

<style scoped>
.pt-title,
.pt-link {
  flex: none;
  font-weight: var(--weight-medium);
  color: var(--color-text);
}
.pt-link {
  border: none;
  background: transparent;
  padding: 0;
  font: inherit;
  cursor: pointer;
  transition: color var(--duration-fast) var(--ease-out);
}
.pt-link:hover {
  color: var(--color-accent);
  text-decoration: underline;
}
.pt-detail {
  color: var(--color-text);
  font-size: var(--text-sm);
  line-height: var(--leading-normal);
}
</style>
