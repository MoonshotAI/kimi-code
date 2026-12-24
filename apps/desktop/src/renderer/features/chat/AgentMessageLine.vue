<script setup lang="ts">
import { computed, inject } from 'vue';
import { useI18n } from 'vue-i18n';
import { panelApiKey } from '../../client/panel';
import { Icon } from '../../ui';
import { AgentMessagesKey, type AgentNote } from './agentMessages';
import ToolDisclosure from './tool-calls/ToolDisclosure.vue';

const props = defineProps<{ note?: AgentNote; steerSummary?: string }>();
const { t } = useI18n();
const panel = inject(panelApiKey, undefined);
const feed = inject(AgentMessagesKey, undefined);
const member = computed(() => props.note && feed?.members.get(props.note.agentId));
const label = computed(() => {
  const note = props.note;
  if (!note) return t('conversation.agentSentToMain');
  const name = member.value?.name ?? '';
  if (note.direction === 'direct') return t('conversation.agentYouSentToSub', { name });
  if (note.direction === 'reply') return t('conversation.agentReceivedFromSub', { name });
  return t('conversation.agentSentToSub', { name });
});
const summary = computed(() => props.note ? (props.note.summary || props.note.text) : props.steerSummary);
const clickable = computed(() => !!member.value);
function open(): void {
  if (member.value) panel?.openAgent(member.value.id);
}
</script>

<template>
  <ToolDisclosure v-if="!note || member" status="ok" class="agent-message-line">
    <template #leading><Icon name="robot" size="sm" /></template>
    <component
      :is="clickable ? 'button' : 'span'"
      class="agent-route"
      :class="{ clickable }"
      :type="clickable ? 'button' : undefined"
      @click="open"
    >
      <span class="action">{{ label }}</span>
      <span v-if="summary" class="preview">{{ summary }}</span>
    </component>
  </ToolDisclosure>
</template>

<style scoped>
.agent-route {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: var(--space-3);
  font: inherit;
  color: inherit;
  line-height: var(--space-6);
}
button.agent-route {
  cursor: pointer;
  padding: 0;
  border: 0;
  background: transparent;
  border-radius: var(--radius-sm);
  text-align: left;
}
button.agent-route:hover { color: var(--color-text); }
button.agent-route:focus-visible { outline: none; box-shadow: var(--p-focus-ring); }
.action {
  flex: none;
  color: var(--color-text);
  white-space: nowrap;
}
.preview {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.open-ic { flex: none; color: var(--color-text-faint); }
</style>
