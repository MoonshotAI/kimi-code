<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppHostConnectFailure } from '../../core/api';
import { copyTextToClipboard } from '../../core/lib';
import { Icon, Link, Spinner, Tooltip } from '../../ui';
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
        <Link variant="muted" class="etr-action etr-copy" @click="copyDetail">
          <Icon :name="copied ? 'check' : 'copy'" size="sm" />{{ t('common.copy') }}
        </Link>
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
.etr-detail-block { display: flex; box-sizing: border-box; width: 100%; min-width: 0; max-width: 100%; max-height: 120px; align-items: flex-start; gap: var(--space-3); padding: var(--space-2) var(--space-3); overflow: auto; overscroll-behavior: contain; border-radius: var(--radius-md); background: var(--color-well); color: var(--color-text-muted); }
.etr-detail { flex: 1 1 0; width: 0; min-width: 0; margin: 0; font-family: var(--font-mono); font-size: var(--text-xs); line-height: 18px; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.etr-copy { flex: none; }
</style>
