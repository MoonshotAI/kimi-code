<script setup lang="ts">
import { useHistoryState } from '../historyState';
import { useIsMobile } from '../../../client/composables';
import { computed, inject, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Tooltip } from '../../../ui';
import type { ToolCall } from '../../../core/client/types';
import { ResolveDetachableTaskKey } from '../../../client/contracts';
import { parseBashToolArgs } from './toolArgs';
import { parseShellCommandLabel } from '../../../core/lib';
import { createCodeScrollbars } from '../../../markdown/lib/codeScrollbars';
import '../../../markdown/codeScrollbars.css';
import ToolDisclosure from './ToolDisclosure.vue';
import ToolPanel from './ToolPanel.vue';
import OutputPanel from './OutputPanel.vue';
import HighlightedCode from '../../HighlightedCode.vue';

const props = withDefaults(defineProps<{ tool: ToolCall; mobile?: boolean }>(), { mobile: false });

const emit = defineEmits<{ detach: [toolCallId: string] }>();

const { t } = useI18n();

const status = computed<'running' | 'ok' | 'error'>(() => props.tool.status as 'running' | 'ok' | 'error');

const parsedArgs = computed(() => parseBashToolArgs(props.tool.arg));
const command = computed(() => parsedArgs.value.command);
const cwd = computed(() => parsedArgs.value.cwd);

const commandLabel = computed(() => parseShellCommandLabel(command.value));
const runningLabel = computed(() => {
  const program = commandLabel.value.program;
  return program && program !== 'shell'
    ? t('tools.activity.doing.bashProgram', { program })
    : t('tools.activity.doing.bash');
});
const stripCommandPreview = computed(() =>
  isRunning.value ? commandLabel.value.argsPreview || commandLabel.value.display : commandLabel.value.display,
);
const displayCwd = computed(() => commandLabel.value.cwd || cwd.value);

const isRunning = computed(() => props.tool.status === 'running');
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
    <span class="tl-name">{{ isRunning ? runningLabel : t('tools.label.bash') }}</span>
    <span v-if="command && !open" class="tl-mono" :title="command">{{ stripCommandPreview }}</span>
    <template #trailing>
      <Tooltip v-if="canDetach" :text="t('tasks.toBackground')">
        <button
          class="tl-detach"
          :class="{ touch: mobile }"
          type="button"
          :aria-label="t('tasks.toBackground')"
          @click.stop="emit('detach', tool.id)"
        >
          <Icon name="pip" size="sm" aria-hidden="true" />
        </button>
      </Tooltip>
      <span v-if="tool.timing" class="tl-chip">{{ tool.timing }}</span>
    </template>
    <template #body>
      <div ref="boxesEl" class="bash-boxes" :class="{ 'bash-out-nowrap': !outputWrap }">
        <ToolPanel v-if="command" flush compact class="bash-sec" :copy-text="command">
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
        <ToolPanel
          flush
          compact
          class="bash-sec"
          :class="{ 'has-divider': command.length > 0 }"
          :copy-text="hasOutput ? outputText : ''"
        >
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
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--tool-panel-radius);
  background: transparent;
}
.bash-boxes > .tp,
.bash-boxes > .tp.flush.compact {
  position: relative;
  padding: 0;
  gap: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  overflow: visible;
}
.bash-boxes > .tp.flush.compact.has-divider {
  margin-top: calc(-1 * var(--space-1));
  padding-top: var(--space-2);
  border-top: var(--p-hairline) solid var(--color-line);
}
.bash-boxes :deep(.tp-head) {
  min-height: 22px;
  padding: 0;
  justify-content: flex-end;
}
.bash-boxes :deep(.tp-head:has(> .tp-titles:empty)) {
  position: absolute;
  top: -2px;
  right: -4px;
  z-index: 1;
}
.bash-boxes > .tp :deep(.tp-body:has(> .bash-cmd)) {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
}
.bash-boxes > .tp :deep(.tp-body:has(> .bash-cmd)::before) {
  content: '$';
  flex: none;
  font: var(--weight-regular) var(--tool-panel-font-size) / var(--tool-panel-line-height) var(--font-mono);
  color: var(--color-text-faint);
  user-select: none;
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
.bash-boxes :deep(.md-code-scrollbar--horizontal) {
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
  width: 16px;
  height: 16px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-faint);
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
