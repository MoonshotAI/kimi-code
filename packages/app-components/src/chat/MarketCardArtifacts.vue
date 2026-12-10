<script setup lang="ts">
import { computed, inject } from 'vue';
import { OpenMarketCardKey } from '@moonshot-ai/app-client/contracts';
import { parseMarketCardArtifact, type MarketCardArtifact } from '@moonshot-ai/app-core/client';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import { turnBlocks } from '../chatTurnRendering';
import ResultArtifactCard from './ResultArtifactCard.vue';

const props = defineProps<{ turns: readonly ChatTurn[] }>();
const open = inject(OpenMarketCardKey, undefined);
const { t } = useKimiI18n();

const artifacts = computed(() => {
  const cards = new Map<string, MarketCardArtifact>();
  for (const turn of props.turns) {
    if (turn.role !== 'assistant') continue;
    for (const block of turnBlocks(turn)) {
      if (block.kind !== 'tool' || block.tool.status !== 'ok') continue;
      const artifact = parseMarketCardArtifact(block.tool.name, block.tool.output ?? []);
      if (!artifact) continue;
      const key = JSON.stringify([artifact.workspaceId, artifact.cardId]);
      cards.delete(key);
      cards.set(key, artifact);
    }
  }
  return [...cards].map(([key, artifact]) => ({ key, ...artifact }));
});
</script>

<template>
  <div v-if="artifacts.length" class="market-artifacts">
    <ResultArtifactCard
      v-for="artifact in artifacts"
      :key="artifact.key"
      :title="artifact.title"
      :kind="t('workspace.market.cardType')"
      icon="folder-tree"
      :action="t('workspace.market.openInPanel')"
      :disabled="!open"
      @open="open?.(artifact.workspaceId, artifact.cardId)"
    />
  </div>
</template>

<style scoped>
.market-artifacts { display: grid; gap: var(--space-2); margin-top: var(--space-3); }
</style>
