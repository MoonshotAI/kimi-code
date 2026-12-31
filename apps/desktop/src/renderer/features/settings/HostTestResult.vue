<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppHostConnectFailure } from '../../core/api';
import { copyTextToClipboard } from '../../core/lib';
import { Link, LogBlock, Spinner, Tooltip } from '../../ui';
import { InlineNotice } from './ui';

const UPDATE_COMMAND = 'kimi upgrade';
const INSTALL_COMMAND = 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash';
const WINDOWS_INSTALL_COMMAND = 'irm https://code.kimi.com/kimi-code/install.ps1 | iex';

const props = defineProps<{
  state: 'running' | 'failed';
  endpoint: string;
  failure?: AppHostConnectFailure;
  reason?: string;
  hint?: string;
  detail?: string;
}>();

const { t } = useI18n();
const commandCopied = ref(false);
let commandCopiedTimer = 0;

const isInstallFailure = computed(
  () => props.failure === 'executor_not_found' || props.failure === 'executor_not_found_windows',
);
const command = computed(() => {
  if (props.failure === 'executor_not_found_windows') return WINDOWS_INSTALL_COMMAND;
  if (props.failure === 'executor_not_found') return INSTALL_COMMAND;
  if (props.failure === 'executor_outdated') return UPDATE_COMMAND;
  return '';
});
const commandLabel = computed(() => isInstallFailure.value
  ? 'settings.hosts.copyInstallCommand'
  : 'settings.hosts.copyUpdateCommand');

watch(
  () => [props.state, props.endpoint, props.failure, props.reason, props.detail] as const,
  () => {
    commandCopied.value = false;
    window.clearTimeout(commandCopiedTimer);
  },
);

async function copyCommand(): Promise<void> {
  if (!await copyTextToClipboard(command.value)) return;
  commandCopied.value = true;
  window.clearTimeout(commandCopiedTimer);
  commandCopiedTimer = window.setTimeout(() => {
    commandCopied.value = false;
  }, 1200);
}

onUnmounted(() => {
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
      <InlineNotice v-if="reason" tone="danger" class="etr-reason">{{ reason }}</InlineNotice>
      <p v-if="hint || command" class="etr-solution">
        <span v-if="hint" class="etr-hint">{{ hint }}</span><Tooltip v-if="command" :text="command"><Link
          underline
          class="etr-action etr-command"
          :class="isInstallFailure ? 'etr-install-command' : 'etr-update-command'"
          @click.stop="copyCommand"
        >{{ t(commandCopied ? 'settings.copied' : commandLabel) }}</Link></Tooltip>
      </p>
      <LogBlock v-if="detail" :text="detail" />
    </div>
  </div>
</template>

<style scoped>
.etr { min-width: 0; color: var(--color-text); font-family: var(--font-ui); font-size: var(--text-xs); line-height: var(--leading-settings-caption); }
.etr-line { display: flex; align-items: baseline; gap: var(--space-2); min-width: 0; }
.etr-line--running { align-items: center; }
.etr-marker { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 16px; height: 18px; color: var(--color-text-faint); }
.etr-label { flex: none; color: var(--color-text-faint); }
.etr-endpoint { overflow: hidden; min-width: 0; color: var(--color-text-faint); text-overflow: ellipsis; white-space: nowrap; }
.etr-failure { display: flex; flex-direction: column; align-items: stretch; gap: var(--space-2); width: 100%; min-width: 0; }
.etr-solution { margin: 0; min-width: 0; }
.etr-hint { color: var(--color-text-muted); }
.etr-command { display: inline; margin-inline-start: var(--space-2); color: var(--color-link); vertical-align: baseline; white-space: nowrap; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.etr-command:hover { color: var(--color-link-hover); }
</style>
