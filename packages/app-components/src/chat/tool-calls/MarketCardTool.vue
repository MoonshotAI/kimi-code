<script setup lang="ts">
import { computed, inject } from 'vue';
import { OpenMarketCardKey } from '@moonshot-ai/app-client/contracts';
import { parseMarketCardArtifact } from '@moonshot-ai/app-core/client';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import GenericTool from './GenericTool.vue';
import type { ToolCardProps } from './useToolCard';

const props = defineProps<ToolCardProps>();
const artifact = computed(() => parseMarketCardArtifact(props.tool.name, props.tool.output ?? []));
const open = inject(OpenMarketCardKey, undefined);
const { t } = useKimiI18n();
</script>
<template>
  <GenericTool v-bind="props" />
  <button v-if="artifact && open" type="button" @click="open(artifact.workspaceId, artifact.cardId)">{{ t('workspace.market.openCard') }} · {{ artifact.title }}</button>
</template>
