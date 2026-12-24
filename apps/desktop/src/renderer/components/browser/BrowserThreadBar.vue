<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Icon, Tooltip } from '@moonshot-ai/app-ui';

const props = defineProps<{
  controller: { agentId: string; threadTitle?: string };
  control: 'thread' | 'user';
  activity?: string;
  refusals?: number;
  canOpenThread?: boolean;
}>();
const emit = defineEmits<{ takeOver: []; handBack: []; openThread: [threadId: string] }>();
const { t } = useI18n();

const nudged = ref(false);
let timer: ReturnType<typeof setTimeout> | undefined;
watch(() => props.refusals, () => {
  nudged.value = true;
  clearTimeout(timer);
  timer = setTimeout(() => { nudged.value = false; }, 300);
});
onUnmounted(() => clearTimeout(timer));
</script>

<template>
  <div class="thread-bar" :data-control="control">
    <Icon :name="control === 'user' ? 'hand' : 'robot'" class="thread-bar-icon" />
    <strong v-if="control === 'user'" class="thread-bar-fixed">{{ t('browser.browserControl.youAreInControl') }}</strong>
    <button v-if="canOpenThread && controller.agentId !== 'main'" type="button" class="thread-bar-name" @click="emit('openThread', controller.agentId)">{{ controller.threadTitle ?? t('browser.browserControl.thread') }}</button>
    <span v-else class="thread-bar-name">{{ controller.agentId === 'main' ? t('browser.browserControl.coordinator') : controller.threadTitle ?? t('browser.browserControl.thread') }}</span>
    <span class="thread-bar-fixed">{{ t(control === 'user' ? 'browser.browserControl.isWaiting' : 'browser.browserControl.usingThisPage') }}</span>
    <span class="thread-bar-activity">{{ control === 'thread' ? activity : '' }}</span>
    <Tooltip :text="t(control === 'user' ? 'browser.browserControl.handBackHint' : 'browser.controlTakeoverHint')">
      <Button v-if="control === 'user'" class="thread-bar-action" variant="secondary" size="xs" @click="emit('handBack')">{{ t('browser.browserControl.handBack') }}</Button>
      <Button v-else class="thread-bar-action" :class="{ 'is-nudged': nudged }" variant="secondary" size="xs" @click="emit('takeOver')"><Icon name="hand" size="sm" />{{ t('browser.browserControl.takeOver') }}</Button>
    </Tooltip>
  </div>
</template>

<style scoped>
.thread-bar { flex: none; display: flex; align-items: center; gap: var(--space-1); min-width: 0; min-height: var(--space-10); padding: 0 var(--space-2) 0 var(--space-4); border-bottom: var(--p-hairline) solid var(--color-line); font-size: var(--ui-b2); white-space: nowrap; }
.thread-bar-icon { flex: none; margin-right: var(--space-1); color: var(--color-text-muted); }
.thread-bar-fixed { flex: none; }
strong.thread-bar-fixed, .thread-bar-name { font-weight: 500; }
.thread-bar-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
button.thread-bar-name { padding: 0; border: 0; background: none; color: inherit; font: inherit; font-weight: 500; cursor: pointer; }
button.thread-bar-name:hover { text-decoration: underline; }
.thread-bar-activity { flex: 1 1 0; min-width: 0; margin-inline: var(--space-1) var(--space-2); overflow: hidden; text-overflow: ellipsis; color: var(--color-text-muted); }
.thread-bar-action { flex: none; }
.is-nudged { animation: thread-bar-nudge var(--duration-slow) var(--ease-out); }
@keyframes thread-bar-nudge { 33% { transform: translateX(calc(var(--space-05) * -1)); } 66% { transform: translateX(var(--space-05)); } }
@media (prefers-reduced-motion: reduce) { .is-nudged { animation: none; } }
</style>
