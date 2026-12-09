<script setup lang="ts">
import { ref } from 'vue';
import type { AppMarketCard } from '@moonshot-ai/app-core/api';
import type { useMarketCards } from '@moonshot-ai/app-client/composables';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import { Dialog } from '@moonshot-ai/app-ui';
import MarketCardFacts from './MarketCardFacts.vue';
import MarketCardEvidence from './MarketCardEvidence.vue';

defineProps<{ card: AppMarketCard; busy: boolean; error?: string; workspaceName?: string; reads: Pick<ReturnType<typeof useMarketCards>, 'getRun' | 'readArtifact'> }>();
const emit = defineEmits<{ back: []; retry: []; refresh: []; session: [id: string] }>();
const { t } = useKimiI18n();
const overlay = ref<{ mode: 'attempt' | 'evidence' | 'table'; runId: string }>();
function open(mode: 'attempt' | 'evidence' | 'table', runId: string | undefined) {
  if (!runId) return;
  overlay.value = { mode, runId };
}
function close() {
  overlay.value = undefined;
}
</script>
<template>
  <section class="detail">
    <Dialog :open="!!overlay" :aria-label="overlay ? t('workspace.market.' + overlay.mode) : undefined" :close-on-overlay="false" size="xl" hide-close panel-class="market-card-evidence-dialog" initial-focus="button[autofocus]" @close="close">
      <MarketCardEvidence v-if="overlay" :card-id="card.cardId" :run-id="overlay.runId" :mode="overlay.mode" :get-run="reads.getRun" :read-artifact="reads.readArtifact" @close="close" />
    </Dialog>
    <div class="detail-content" :inert="!!overlay">
      <button @click="emit('back')">‹ {{ t('workspace.market.back') }}</button>
      <p v-if="workspaceName" class="project-name">{{ workspaceName }}</p>
      <MarketCardFacts :card="card" />
      <p v-if="error" role="alert">{{ error }} <button @click="emit('retry')">{{ t('workspace.market.retry') }}</button></p>
      <div class="actions">
        <button :disabled="busy || !!card.integrityError || card.lastAttempt?.state === 'running'" @click="emit('refresh')">{{ t('workspace.market.refresh') }}</button>
        <button :disabled="!card.lastSuccess" @click="open('evidence', card.lastSuccess?.runId)">{{ t('workspace.market.evidence') }}</button>
        <button :disabled="!card.lastAttempt" @click="open('attempt', card.lastAttempt?.runId)">{{ t('workspace.market.attempt') }}</button>
        <button :disabled="!card.lastSuccess" @click="open('table', card.lastSuccess?.runId)">{{ t('workspace.market.table') }}</button>
        <button v-if="card.identity?.sourceSessionId" @click="emit('session', card.identity.sourceSessionId)">{{ t('workspace.market.session') }}</button>
      </div>
    </div>
  </section>
</template>
<style scoped>
.detail { padding: var(--market-board-padding, clamp(18px, 4vw, 56px)); max-width: 960px; margin-inline: auto; display: grid; gap: var(--space-6); }
.detail-content { display: grid; gap: var(--space-6); }
.detail-content > button { justify-self: start; }
.project-name { margin: 0; color: var(--color-text-muted); overflow-wrap: anywhere; }
.actions { display: flex; gap: var(--space-2); flex-wrap: wrap; }
button { font: inherit; color: inherit; border: 1px solid var(--color-line); background: transparent; border-radius: 6px; padding: var(--space-2) var(--space-3); cursor: pointer; }
button:disabled { opacity: .45; cursor: default; }
</style>
