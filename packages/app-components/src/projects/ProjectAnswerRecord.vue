<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon } from '@moonshot-ai/app-ui';
import { answerRecord } from './projectQuestion';

const props = defineProps<{ rows: readonly { question: string; answer: string }[] }>();
const { t } = useI18n();
const items = computed(() => answerRecord(props.rows));
</script>

<template>
  <div class="par" role="group" :aria-label="t('projects.question.answered')">
    <div v-for="(item, index) in items" :key="index" class="par-item">
      <Icon class="par-icon" name="help-circle" size="sm" />
      <div class="par-text">
        <template v-if="item.questions.length === 1">
          <span class="par-question">{{ item.questions[0] }}</span>
          <span class="par-answer">{{ item.answer }}</span>
        </template>
        <template v-else>
          <span v-for="question in item.questions" :key="question" class="par-question par-line">{{ question }}</span>
          <span class="par-answer par-line">{{ item.answer }}</span>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.par { display: flex; flex-direction: column; gap: 4px; font: var(--text-base)/20px var(--font-ui); }
.par-item { display: flex; gap: var(--space-2); min-width: 0; }
.par-icon { flex: none; margin-top: 2px; color: var(--color-text-faint); }
.par-text { min-width: 0; overflow-wrap: anywhere; }
.par-question { color: var(--color-text-muted); }
.par-question:not(.par-line)::after { content: ' · '; color: var(--color-text-faint); }
.par-answer { color: var(--color-text); white-space: pre-wrap; }
.par-line { display: block; }
</style>
