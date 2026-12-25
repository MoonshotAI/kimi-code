<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppHostConnectFailure } from '../../core/api';
import { copyTextToClipboard } from '../../core/lib';
import { Icon, IconButton, Link, Spinner, Tooltip } from '../../ui';
import { InlineNotice } from './ui';

const UPDATE_COMMAND = 'kimi upgrade';
const INSTALL_COMMAND = 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash';

const props = defineProps<{
  state: 'running' | 'failed';
  endpoint: string;
  failure?: AppHostConnectFailure;
  reason?: string;
  hint?: string;
  detail?: string;
}>();

const { t } = useI18n();
const copied = ref(false);
const commandCopied = ref(false);
let copiedTimer = 0;
let commandCopiedTimer = 0;

const command = computed(() => props.failure === 'executor_not_found'
  ? INSTALL_COMMAND
  : props.failure === 'executor_outdated'
    ? UPDATE_COMMAND
    : '');
const commandLabel = computed(() => props.failure === 'executor_not_found'
  ? 'settings.hosts.copyInstallCommand'
  : 'settings.hosts.copyUpdateCommand');

watch(
  () => [props.state, props.endpoint, props.failure, props.reason, props.detail] as const,
  () => {
    commandCopied.value = false;
    window.clearTimeout(commandCopiedTimer);
  },
);

async function copyDetail(): Promise<void> {
  if (!await copyTextToClipboard(props.detail ?? '')) return;
  copied.value = true;
  window.clearTimeout(copiedTimer);
  copiedTimer = window.setTimeout(() => {
    copied.value = false;
  }, 1200);
}

async function copyCommand(): Promise<void> {
  if (!await copyTextToClipboard(command.value)) return;
  commandCopied.value = true;
  window.clearTimeout(commandCopiedTimer);
  commandCopiedTimer = window.setTimeout(() => {
    commandCopied.value = false;
  }, 1200);
}

onUnmounted(() => {
  window.clearTimeout(copiedTimer);
  window.clearTimeout(commandCopiedTimer);
});
</script>

<template>
  <div class="etr" role="status">
    <div v-if="state === 'running'" class="etr-line etr-line--running">
      <span class="etr-marker"><Spinner size="xs" /></span>
      <span class="etr-label">{{ t('settings.hosts.testing') }}</span>
      <span v-if="endpoint" class="etr-endpoint" :title="endpoint">{{ endpoint }}</span>
    </div>
    <div v-else class="etr-failure" role="alert">
      <InlineNotice v-if="reason" tone="error" class="etr-reason">{{ reason }}</InlineNotice>
      <p v-if="hint || command" class="etr-solution">
        <span v-if="hint" class="etr-hint">{{ hint }}</span><Tooltip v-if="command" :text="command"><Link
          variant="muted"
          class="etr-action etr-command"
          :class="failure === 'executor_not_found' ? 'etr-install-command' : 'etr-update-command'"
          @click.stop="copyCommand"
        >{{ t(commandCopied ? 'settings.copied' : commandLabel) }}</Link></Tooltip>
      </p>
      <div v-if="detail" class="etr-detail-block">
        <pre class="etr-detail">{{ detail }}</pre>
        <IconButton
          size="sm"
          class="etr-copy"
          :label="t('common.copy')"
          :tooltip="t('common.copy')"
          @click="copyDetail"
        >
          <Icon :name="copied ? 'check' : 'copy'" size="md" />
        </IconButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.etr { min-width: 0; color: var(--color-text); font-family: var(--font-ui); font-size: var(--text-xs); line-height: 18px; }
.etr-line { display: flex; align-items: baseline; gap: var(--space-2); min-width: 0; }
.etr-line--running { align-items: center; }
.etr-marker { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 16px; height: 18px; color: var(--color-text-faint); }
.etr-label { flex: none; color: var(--color-text-faint); }
.etr-endpoint { overflow: hidden; min-width: 0; color: var(--color-text-faint); text-overflow: ellipsis; white-space: nowrap; }
.etr-failure { display: flex; flex-direction: column; align-items: stretch; gap: var(--space-2); width: 100%; min-width: 0; }
.etr-solution { margin: 0; min-width: 0; }
.etr-hint { color: var(--color-text-muted); }
.etr-action:hover:not(:disabled) { text-decoration: underline; text-underline-offset: 2px; }
.etr-command { display: inline; vertical-align: baseline; white-space: nowrap; }
.etr-hint + .etr-command { margin-inline-start: var(--space-1-5); }
.etr-detail-block { position: relative; display: flex; box-sizing: border-box; width: 100%; min-width: 0; max-width: 100%; max-height: 120px; align-items: flex-start; padding: var(--space-2) 34px var(--space-2) var(--space-3); overflow: auto; overscroll-behavior: contain; border: var(--p-hairline) solid color-mix(in srgb, var(--color-text) 14.4%, transparent); border-radius: var(--radius-md); color: var(--color-text-muted); }
.etr-detail { flex: 1 1 0; width: 0; min-width: 0; margin: 0; font-family: var(--font-mono); font-size: var(--text-xs); line-height: 18px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.etr-copy { position: absolute; top: var(--space-1); right: var(--space-1); color: var(--color-text-muted); opacity: 0; transition: opacity var(--duration-fast) var(--ease-out); }
.etr-detail-block:hover .etr-copy,
.etr-detail-block:focus-within .etr-copy { opacity: 1; }
</style>
