<script setup lang="ts">
import type { AppMarketCard } from '@moonshot-ai/app-core/api';
import { useKimiI18n } from '@moonshot-ai/app-i18n';

defineProps<{ card: AppMarketCard }>();
const { t } = useKimiI18n();
</script>

<template>
  <div class="facts">
    <header><strong>{{ card.identity?.title ?? card.cardId }}</strong>
      <span v-if="card.identity">{{ card.identity.binding.securityCode }} · {{ t('workspace.market.' + card.identity.binding.adjustment) }}</span>
    </header>
    <div class="price"><small>{{ t('workspace.market.closePrice') }}</small>
      <b>{{ card.lastSuccess?.quote.close ?? t('workspace.market.noData') }}</b>
      <span v-if="card.lastSuccess">{{ card.lastSuccess.quote.currency }} / {{ card.lastSuccess.quote.unit }}</span>
    </div>
    <dl>
      <dt>{{ t('workspace.market.tradeDate') }}</dt><dd>{{ card.lastSuccess?.quote.tradeDate ?? '—' }}</dd>
      <dt>{{ t('workspace.market.source') }}</dt><dd>{{ card.lastSuccess?.quote.actualSource ?? card.identity?.binding.actualSource ?? '—' }}</dd>
      <dt>{{ t('workspace.market.lastSuccess') }}</dt><dd>{{ card.lastSuccess?.refreshedAt ?? '—' }}</dd>
    </dl>
    <div v-if="card.lastAttempt" class="attempt" :data-state="card.lastAttempt.state">
      <strong>{{ t('workspace.market.' + card.lastAttempt.state) }}</strong>
      <span>{{ t('workspace.market.requested') }} {{ card.lastAttempt.requestedDate }}</span>
    </div>
    <p v-if="card.integrityError" role="alert">{{ card.integrityError }}</p>
  </div>
</template>

<style scoped>
.facts { display: grid; gap: var(--space-4); }
header, .attempt { display: grid; gap: var(--space-1); }
header strong { font-size: 1.1rem; }
header span, .price span, small, dt, .attempt span { color: var(--color-text-muted); font-size: var(--text-sm); }
.price b { font-size: clamp(1.8rem, 3vw, 2.8rem); letter-spacing: -.04em; font-variant-numeric: tabular-nums; }
.price span { margin-inline-start: var(--space-2); }
.price small { display: block; }
dl { display: grid; grid-template-columns: auto 1fr; gap: var(--space-2); margin: 0; font-size: var(--text-sm); }
dd { margin: 0; text-align: right; overflow-wrap: anywhere; }
.attempt { padding: var(--space-3); border-radius: 8px; background: var(--color-surface); }
.attempt[data-state="success"] strong { color: var(--color-success); }
.attempt[data-state="empty"] strong { color: var(--color-warning); }
</style>
