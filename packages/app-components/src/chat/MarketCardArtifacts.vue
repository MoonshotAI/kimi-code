<script setup lang="ts">
import { computed, inject } from 'vue';
import { OpenMarketCardKey } from '@moonshot-ai/app-client/contracts';
import { parseMarketCardArtifact, type MarketCardArtifact } from '@moonshot-ai/app-core/client';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import { Button, Card, Icon } from '@moonshot-ai/app-ui';
import { turnBlocks } from '../chatTurnRendering';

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
    <article v-for="artifact in artifacts" :key="artifact.key" :aria-label="artifact.title">
      <Card>
        <div class="market-artifact-row">
          <Icon class="market-artifact-icon" name="folder-tree" size="lg" aria-hidden="true" />
          <div class="market-artifact-info">
            <div class="market-artifact-title">{{ artifact.title }}</div>
            <div class="market-artifact-kind">{{ t('workspace.market.cardType') }}</div>
          </div>
          <Button variant="secondary" size="sm" :disabled="!open" @click="open?.(artifact.workspaceId, artifact.cardId)">
            {{ t('workspace.market.openInPanel') }}
          </Button>
        </div>
      </Card>
    </article>
  </div>
</template>

<style scoped>
.market-artifacts { display: grid; gap: var(--space-2); margin-top: var(--space-3); }
.market-artifact-row { display: flex; align-items: center; gap: var(--space-3); }
.market-artifact-icon { flex: none; color: var(--color-text-muted); }
.market-artifact-info { flex: 1; min-width: 0; }
.market-artifact-title { color: var(--color-text); font-weight: var(--weight-medium); overflow-wrap: anywhere; }
.market-artifact-kind { margin-top: var(--space-1); color: var(--color-text-muted); font-size: var(--text-sm); }
</style>
