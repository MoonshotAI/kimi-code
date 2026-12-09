<script setup lang="ts">
import type { MarketDashboardCard, MarketDashboardProjectState } from '@moonshot-ai/app-client/composables';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import MarketCardFacts from './MarketCardFacts.vue';

defineProps<{ cards: MarketDashboardCard[]; projects: MarketDashboardProjectState[]; loading: boolean }>();
const emit = defineEmits<{
  open: [workspaceId: string, cardId: string];
  refresh: [workspaceId: string, cardId: string];
  retry: [workspaceId: string, cardId: string];
  reload: [workspaceId: string];
}>();
const { t } = useKimiI18n();
</script>
<template>
  <section class="board">
    <header><h1>{{ t('workspace.market.dashboard') }}</h1></header>
    <template v-for="project in projects" :key="project.id">
      <p v-if="!project.available" role="alert">{{ t('workspace.market.projectUnavailable', { project: project.name }) }}</p>
      <p v-else-if="project.error" role="alert">
        {{ t('workspace.market.projectError', { project: project.name, error: project.error }) }}
        <button @click="emit('reload', project.id)">{{ t('workspace.market.retry') }}</button>
      </p>
    </template>
    <p v-if="loading && !cards.length" role="status">{{ t('workspace.market.loading') }}</p>
    <p v-else-if="!cards.length && projects.every(project => project.available && !project.error)">{{ t('workspace.market.emptyBoard') }}</p>
    <div v-if="cards.length" class="cards">
      <article v-for="row in cards" :key="row.key" :data-card-key="row.key" :data-workspace-id="row.workspaceId" :data-card-id="row.card.cardId">
        <button class="card-body" @click="emit('open', row.workspaceId, row.card.cardId)">
          <span class="project-name">{{ row.workspaceName }}</span>
          <MarketCardFacts :card="row.card" />
        </button>
        <p v-if="row.error" role="alert">{{ row.error }} <button @click="emit('retry', row.workspaceId, row.card.cardId)">{{ t('workspace.market.retry') }}</button></p>
        <footer>
          <button :disabled="!!row.card.integrityError || row.refreshing || row.card.lastAttempt?.state === 'running'" @click="emit('refresh', row.workspaceId, row.card.cardId)">{{ t('workspace.market.refresh') }}</button>
          <button @click="emit('open', row.workspaceId, row.card.cardId)">{{ t('workspace.market.details') }} ›</button>
        </footer>
      </article>
    </div>
  </section>
</template>
<style scoped>
.board { padding: var(--market-board-padding, clamp(18px, 4vw, 56px)); }
header { margin-bottom: var(--space-6); }
.board > p { color: var(--color-text-muted); line-height: 1.6; }
h1 { margin: 0 0 var(--space-2); font-size: var(--market-board-title-size, clamp(26px, 3vw, 38px)); font-weight: 650; line-height: 1.15; letter-spacing: -.03em; }
.project-name { display: block; margin-bottom: var(--space-2); color: var(--color-text-muted); overflow-wrap: anywhere; }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 255px), 1fr)); gap: var(--space-4); }
article { display: flex; flex-direction: column; border: 1px solid var(--color-line); border-radius: 12px; padding: var(--space-4); min-width: 0; }
.card-body { width: 100%; text-align: start; flex: 1; }
button { color: inherit; font: inherit; cursor: pointer; background: transparent; border: 0; padding: 0; }
button:disabled { opacity: .5; cursor: default; }
footer { display: flex; justify-content: space-between; margin-top: var(--space-4); padding-top: var(--space-3); border-top: 1px solid var(--color-line); color: var(--color-text-muted); }
footer button:last-child { color: var(--color-accent); }
</style>
