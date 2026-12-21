<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { Button, Card, Link } from '@moonshot-ai/app-ui';
import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { chatMcpOpenBlocked, hasChatMcpDesktopOpener, openChatMcpAuthorization } from '@moonshot-ai/app-client/composables';
import OutputPanel from './OutputPanel.vue';

const props = defineProps<{ tool: ToolCall }>();
const { t } = useI18n();
const card = computed(() => props.tool.mcpAuth);
const request = computed(() => card.value?.phase === 'waiting' ? card.value.request : undefined);
const expired = ref(false);
const copyState = ref<'idle' | 'copied' | 'failed'>('idle');
watch(request, (current, _, onCleanup) => {
  copyState.value = 'idle';
  expired.value = current !== undefined && current.expiresAt <= Date.now();
  if (!current || expired.value) return;
  const timer = setTimeout(() => { expired.value = true; }, current.expiresAt - Date.now());
  onCleanup(() => clearTimeout(timer));
}, { immediate: true });
const phase = computed(() => expired.value ? 'expired' : card.value?.phase);
const active = computed(() => expired.value ? undefined : request.value);
const serverLabel = computed(() => card.value?.serverName.replace(/^plugin-[^:]+:/u, ''));

function openPage(event: MouseEvent) {
  const current = active.value;
  if (!current || current.expiresAt <= Date.now()) {
    event.preventDefault();
    return;
  }
  if (hasChatMcpDesktopOpener()) {
    event.preventDefault();
    void openChatMcpAuthorization(current);
  } else if (event.currentTarget instanceof HTMLButtonElement) {
    window.open(current.authorizationUrl, '_blank', 'noopener,noreferrer');
  }
}

async function copyLink() {
  const current = active.value;
  if (!current || current.expiresAt <= Date.now()) return;
  const ok = await copyTextToClipboard(current.authorizationUrl);
  if (active.value === current) copyState.value = ok ? 'copied' : 'failed';
}
</script>

<template>
  <Card v-if="card" class="mcp-auth-card" :size="active ? 'md' : 'sm'">
    <div class="mcp-auth-status" role="status">
      {{ t(`tools.mcpAuth.${phase}`, { server: serverLabel }) }}
    </div>
    <template v-if="active">
      <div class="mcp-auth-url" dir="ltr">
        <Link :href="active.authorizationUrl" variant="muted" external @click="openPage">{{ active.authorizationUrl }}</Link>
      </div>
      <p v-if="chatMcpOpenBlocked(active.waitId)" class="mcp-auth-notice" role="alert">{{ t('tools.mcpAuth.blocked') }}</p>
    </template>
    <details v-if="(phase === 'failed' || phase === 'reconnectFailed') && tool.output?.length" class="mcp-auth-notice">
      <summary>{{ t('login.rcViewErrorDetails') }}</summary>
      <OutputPanel :lines="tool.output" />
    </details>
    <template v-if="active" #foot>
      <Button variant="secondary" size="xs" @click="openPage">{{ t('tools.mcpAuth.open') }}</Button>
      <Link class="mcp-copy" variant="muted" underline @click="copyLink">
        <span aria-live="polite">{{ t(copyState === 'copied' ? 'login.copied' : 'login.copyLink') }}</span>
      </Link>
      <span v-if="copyState === 'failed'" class="mcp-auth-notice" role="alert">{{ t('remoteControl.copyFailed') }}</span>
    </template>
  </Card>
</template>

<style scoped>
.mcp-auth-card {
  min-width: 0;
  margin-block: 0;
  border: var(--p-hairline) solid var(--color-line);
  border-radius: var(--tool-panel-radius);
  background: transparent;
  box-shadow: none;
}
.mcp-auth-card :deep(.ui-card__body),
.mcp-auth-card.ui-card--sm :deep(> .ui-card__body) {
  padding: var(--tool-panel-padding-y) var(--tool-panel-padding-x);
  color: var(--color-text-muted);
}
.mcp-auth-status {
  font-family: var(--font-ui);
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
  font-weight: var(--weight-regular);
  color: var(--color-text);
}
.mcp-auth-url {
  margin-top: var(--space-1);
  padding: 0;
  background: transparent;
  font: var(--weight-regular) var(--tool-panel-font-size)/var(--tool-panel-line-height) var(--font-mono);
  color: var(--color-text-faint);
  overflow-wrap: anywhere;
  user-select: text;
}
.mcp-auth-card :deep(.ui-card__foot) {
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-3);
  margin-top: var(--tool-panel-gap-block);
  padding: 0 var(--tool-panel-padding-x) var(--tool-panel-padding-y);
  border: none;
  background: transparent;
  font-size: var(--tool-panel-font-size);
}
.mcp-auth-card :deep(.ui-card__foot .ui-button--primary) {
  height: 28px;
  padding: 5px 12px;
  border-radius: 6px;
  font-size: var(--tool-panel-font-size);
  line-height: 18px;
}
.mcp-auth-notice {
  margin: var(--tool-panel-gap-block) 0 0;
  font-size: var(--tool-panel-font-size);
  line-height: var(--tool-panel-line-height);
  color: var(--color-text-muted);
}
details.mcp-auth-notice > summary {
  list-style: none;
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  cursor: pointer;
  user-select: none;
  font: var(--weight-regular) var(--tool-panel-font-size)/var(--tool-panel-line-height) var(--font-ui);
  color: var(--color-text-faint);
}
details.mcp-auth-notice > summary::-webkit-details-marker {
  display: none;
}
details.mcp-auth-notice > summary::before {
  content: '';
  flex: none;
  width: 12px;
  height: 12px;
  background-color: currentColor;
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='M8.06303 6.3044C8.23768 6.12848 8.23717 5.84444 8.06188 5.66916L4.57452 2.1818C4.39878 2.00606 4.11386 2.00606 3.93812 2.1818C3.76239 2.35753 3.76239 2.64246 3.93812 2.8182L7.10843 5.9885L3.93641 9.16052C3.76022 9.33671 3.76073 9.62142 3.93756 9.79697C4.11439 9.97252 4.39905 9.97162 4.57462 9.79507L8.06303 6.3044Z' fill='black'/%3E%3C/svg%3E") center / contain no-repeat;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='M8.06303 6.3044C8.23768 6.12848 8.23717 5.84444 8.06188 5.66916L4.57452 2.1818C4.39878 2.00606 4.11386 2.00606 3.93812 2.1818C3.76239 2.35753 3.76239 2.64246 3.93812 2.8182L7.10843 5.9885L3.93641 9.16052C3.76022 9.33671 3.76073 9.62142 3.93756 9.79697C4.11439 9.97252 4.39905 9.97162 4.57462 9.79507L8.06303 6.3044Z' fill='black'/%3E%3C/svg%3E") center / contain no-repeat;
  transition: transform var(--duration-base) var(--ease-out);
}
details.mcp-auth-notice[open] > summary::before {
  transform: rotate(90deg);
}
details.mcp-auth-notice > summary:hover {
  color: var(--color-text-muted);
}
details.mcp-auth-notice > .op {
  margin-top: 6px;
  padding: 0;
  color: var(--color-text-muted);
}
</style>
