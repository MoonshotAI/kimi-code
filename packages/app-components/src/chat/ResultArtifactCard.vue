<script setup lang="ts">
import { Button, Card, Icon } from '@moonshot-ai/app-ui';

defineProps<{
  title: string;
  kind: string;
  icon: string;
  action: string;
  disabled?: boolean;
  wholeCard?: boolean;
}>();
const emit = defineEmits<{ open: [] }>();
</script>

<template>
  <article :aria-label="title">
    <Card :class="{ 'artifact-clickable': wholeCard && !disabled }" @click="wholeCard && !disabled && emit('open')">
      <div class="artifact-row">
        <Icon class="artifact-icon" :name="icon" size="lg" aria-hidden="true" />
        <div class="artifact-info">
          <div class="artifact-title">{{ title }}</div>
          <div class="artifact-kind">{{ kind }}</div>
        </div>
        <Button variant="secondary" size="sm" :disabled="disabled" @click.stop="emit('open')">{{ action }}</Button>
      </div>
    </Card>
  </article>
</template>

<style scoped>
.artifact-row { display: flex; align-items: center; gap: var(--space-3); }
.artifact-icon { flex: none; color: var(--color-text-muted); }
.artifact-info { flex: 1; min-width: 0; }
.artifact-title { color: var(--color-text); font-weight: var(--weight-medium); overflow-wrap: anywhere; }
.artifact-kind { margin-top: var(--space-1); color: var(--color-text-muted); font-size: var(--text-sm); }
.artifact-clickable { cursor: pointer; }
.artifact-clickable:hover { border-color: var(--color-line-strong); }
</style>
