<script setup lang="ts">
import { useHistoryState } from '../historyState';
import { useIsMobile } from '@moonshot-ai/app-client/composables';
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton } from '@moonshot-ai/app-ui';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { parseShellCommandLabel } from '@moonshot-ai/app-core/lib';
import { ResolveDetachableTaskKey } from '@moonshot-ai/app-client/contracts';
import { argFallbackText, parseArgRecord, str } from './toolArgs';
import { createCodeScrollbars } from '@moonshot-ai/app-markdown/lib/codeScrollbars';
import '@moonshot-ai/app-markdown/codeScrollbars.css';
import ToolDisclosure from './ToolDisclosure.vue';
import ToolPanel from './ToolPanel.vue';
import OutputPanel from './OutputPanel.vue';
import HighlightedCode from '../../HighlightedCode.vue';

const props = withDefaults(defineProps<{ tool: ToolCall; mobile?: boolean }>(), { mobile: false });

const emit = defineEmits<{ detach: [toolCallId: string] }>();

const { t } = useI18n();

const status = computed<'running' | 'ok' | 'error'>(() => props.tool.status as 'running' | 'ok' | 'error');

const command = computed(() => {
  const d = parseArgRecord(props.tool.arg);
  const cmd = str(d?.command) ?? str(d?.cmd) ?? str(d?.script);
  return (cmd ?? argFallbackText(props.tool.arg)).trim();
});

const cwd = computed(() => {
  const d = parseArgRecord(props.tool.arg);
  return str(d?.cwd) ?? str(d?.workdir) ?? str(d?.directory) ?? '';
});

const panelTitle = computed(() => props.tool.name?.trim() || 'Bash');

const isRunning = computed(() => props.tool.status === 'running');
const parsedCommand = computed(() => parseShellCommandLabel(command.value));
const runningLabel = computed(() =>
  command.value && parsedCommand.value.program
    ? t('tools.agent.status.runningProgram', { program: parsedCommand.value.program })
    : t('tools.agent.status.running'),
);
const stripCommand = computed(() => (isRunning.value ? parsedCommand.value.argsPreview : parsedCommand.value.display));
const displayCwd = computed(() => parsedCommand.value.cwd || cwd.value);
const hasOutput = computed(() => !!props.tool.output && props.tool.output.length > 0);
const outputText = computed(() => (props.tool.output ?? []).join('\n'));
const canExpand = computed(() => hasOutput.value || isRunning.value || command.value.length > 0);
const open = useHistoryState(`tool:${props.tool.id}:open`, props.tool.defaultExpanded === true && canExpand.value);

const isMobile = useIsMobile();
const commandWrap = useHistoryState(`tool:${props.tool.id}:commandWrap`, isMobile.value || props.mobile);
const outputWrap = useHistoryState(`tool:${props.tool.id}:outputWrap`, isMobile.value || props.mobile);

const everOpened = ref(false);
watch(
  open,
  (v) => {
    if (v) everOpened.value = true;
  },
  { immediate: true },
);
const showCommand = computed(() => open.value || everOpened.value);

const boxesEl = ref<HTMLElement | null>(null);
let scrollbars: ReturnType<typeof createCodeScrollbars> | null = null;

watch(
  [showCommand, boxesEl, () => command.value.length > 0],
  ([opened, el]) => {
    if (!opened || !el) return;
    scrollbars ??= createCodeScrollbars(el, { viewports: '.bash-cmd, .op' });
    scrollbars.sync();
  },
  { flush: 'post', immediate: true },
);

onBeforeUnmount(() => {
  scrollbars?.destroy();
  scrollbars = null;
});

const resolveDetachableTask = inject(ResolveDetachableTaskKey, undefined);
const canDetach = computed(() => isRunning.value && resolveDetachableTask?.(props.tool.id) === true);

watch(
  () => [props.tool.defaultExpanded, props.tool.output?.length, props.tool.status] as const,
  () => {
    if (props.tool.defaultExpanded === true && canExpand.value) open.value = true;
  },
);
</script>

<template>
  <ToolDisclosure :status="status" :open="open" :expandable="canExpand" @toggle="open = !open">
    <template #leading><Icon name="terminal" size="sm" /></template>
    <span class="tl-name" :class="{ 'tl-status-run': isRunning }">{{ isRunning ? runningLabel : t('tools.label.bash') }}</span>
    <span v-if="stripCommand" class="tl-mono" :title="command">{{ stripCommand }}</span>
    <template #status>
      <span v-if="status === 'error'" class="tl-status-err">· {{ t('tools.agent.status.error') }}</span>
    </template>
    <template #trailing>
      <button
        v-if="canDetach"
        class="tl-detach"
        :class="{ touch: mobile }"
        type="button"
        @click.stop="emit('detach', tool.id)"
      >
        {{ t('tasks.toBackground') }}
      </button>
    </template>
    <template #body>
      <div ref="boxesEl" class="bash-boxes" :class="{ 'bash-out-nowrap': !outputWrap }">
        <ToolPanel v-if="command" flush compact :title="panelTitle" :meta="cwd" :copy-text="command">
          <template #actions>
            <IconButton
              size="sm"
              :label="commandWrap ? t('conversation.unwrapCode') : t('conversation.wrapCode')"
              :tooltip="commandWrap ? t('conversation.unwrapCode') : t('conversation.wrapCode')"
              :pressed="commandWrap"
              @click.stop="commandWrap = !commandWrap"
            >
              <Icon :name="commandWrap ? 'text-wrap-disabled' : 'text-wrap'" size="sm" />
            </IconButton>
          </template>
          <div class="bash-cmd">
            <HighlightedCode v-if="showCommand" :code="command" path="command.bash" :framed="false" :wrap="commandWrap" />
          </div>
        </ToolPanel>
        <ToolPanel flush compact :title="t('tasks.fieldOutput')" :copy-text="hasOutput ? outputText : ''">
          <template v-if="hasOutput" #actions>
            <IconButton
              size="sm"
              :label="outputWrap ? t('conversation.unwrapCode') : t('conversation.wrapCode')"
              :tooltip="outputWrap ? t('conversation.unwrapCode') : t('conversation.wrapCode')"
              :pressed="outputWrap"
              @click.stop="outputWrap = !outputWrap"
            >
              <Icon :name="outputWrap ? 'text-wrap-disabled' : 'text-wrap'" size="sm" />
            </IconButton>
          </template>
          <OutputPanel
            :lines="tool.output"
            :empty-text="isRunning ? t('tools.output.waiting') : t('tools.output.empty')"
          />
        </ToolPanel>
        <div v-if="displayCwd" class="bash-cwd"><span>cwd</span>{{ displayCwd }}</div>
      </div>
    </template>
  </ToolDisclosure>
</template>

<style scoped>
.bash-boxes {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
  padding: var(--tool-panel-padding-y) var(--tool-panel-padding-x);
  border-radius: var(--tool-panel-radius);
  background: var(--color-fill-1);
}

.bash-boxes > :deep(.tp),
.bash-boxes > :deep(.tp.flush.compact) {
  padding: 0;
  gap: 0;
  border-radius: 0;
  background: transparent;
  overflow: visible;
}
.bash-boxes > :deep(.tp > .tp-head),
.bash-boxes > :deep(.tp.flush.compact > .tp-head) {
  height: 0;
  min-height: 0;
  padding: 0;
  overflow: visible;
}
.bash-boxes > :deep(.tp + .tp > .tp-head) {
  display: none;
}
.bash-boxes :deep(.tp-titles) {
  display: none;
}
.bash-boxes > :deep(.tp:first-child > .tp-head .ui-icon-button) {
  position: absolute;
  top: 7px;
  right: 8px;
  z-index: 2;
}
.bash-boxes > :deep(.tp:first-child > .tp-head .ui-icon-button[aria-pressed]) {
  right: 30px;
}
.bash-boxes > :deep(.tp:has(.bash-cmd) > .tp-body) {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding-right: 44px;
}
.bash-boxes > :deep(.tp:has(.bash-cmd) > .tp-body)::before {
  content: '$';
  flex: none;
  font: var(--weight-regular) var(--tool-panel-font-size)/var(--tool-panel-line-height) var(--font-mono);
  color: var(--color-text-faint);
  user-select: none;
}
.bash-boxes > :deep(.tp:not(:first-child):not(:has(.bash-cmd))) {
  background: transparent;
}

.bash-cmd {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
  max-height: calc(6 * var(--tool-panel-line-height));
  overflow: auto;
  overscroll-behavior: auto;
  scrollbar-width: none;
}
.bash-cmd::-webkit-scrollbar {
  display: none;
}
.bash-boxes > :deep(.tp .md-code-scrollbar--horizontal) {
  display: none !important;
}
.bash-cmd :deep(.hl-body) {
  padding: 0 !important;
}
.bash-cmd :deep(.hl-row) {
  min-height: var(--tool-panel-line-height);
  line-height: var(--tool-panel-line-height);
}
.bash-cmd :deep(.hl-text) {
  padding-right: 0;
}
.bash-cmd :deep(.hl-text),
.bash-cmd :deep(.hl-text span) {
  color: var(--color-text-faint) !important;
}
.bash-boxes .bash-cmd :deep(.hl-code),
.bash-boxes :deep(.op) {
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
}

.bash-boxes :deep(.op) {
  margin-top: 0;
  padding: 0;
  overscroll-behavior: auto;
  border-radius: 0;
}
.tool-line.err .bash-boxes :deep(.op) {
  color: var(--color-danger);
}
.bash-cwd {
  margin-top: calc(-1 * var(--space-1));
  padding-top: var(--space-1-5);
  border-top: var(--p-hairline) solid var(--color-line);
  font-family: var(--font-mono);
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
  color: var(--color-text-quaternary);
  overflow-wrap: anywhere;
  user-select: text;
}
.bash-cwd > span {
  margin-right: var(--space-2);
  color: var(--color-text-faint);
}
.bash-boxes.bash-out-nowrap :deep(.op) {
  padding-right: 0;
  white-space: pre;
  word-break: normal;
}
.bash-boxes.bash-out-nowrap :deep(.op > div) {
  box-sizing: border-box;
  width: max-content;
  min-width: 100%;
  padding-right: 0;
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
}

.tl-detach {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: center;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-ui);
  font-size: var(--tool-panel-font-size);
  line-height: 18px;
  cursor: pointer;
  flex: none;
}
.tl-detach:hover {
  color: var(--color-text);
}
.tl-detach:focus-visible {
  outline: none;
  box-shadow: var(--p-focus-ring);
}
.tl-detach.touch {
  margin-left: 14px;
}
.tl-detach.touch::after {
  content: '';
  position: absolute;
  inset: -14px;
}
</style>
