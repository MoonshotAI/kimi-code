<script setup lang="ts">
import { computed, provide, useId } from 'vue';
import { FormFieldContextKey } from './formFieldContext';

const props = withDefaults(defineProps<{
  label?: string;
  required?: boolean;
  hint?: string;
  error?: string;
  reserveMessage?: boolean;
}>(), {
  reserveMessage: true,
});

const uid = useId();
const controlId = `${uid}-control`;
const messageId = `${uid}-message`;

const invalid = computed(() => Boolean(props.error));
const message = computed(() => props.error || props.hint || '');
const describedBy = computed(() => (message.value ? messageId : undefined));

provide(FormFieldContextKey, { controlId, messageId, describedBy, invalid });
</script>

<template>
  <div class="ui-form-field" :class="{ 'has-error': invalid }">
    <label v-if="label" class="ui-form-field__label" :for="controlId">
      {{ label }}<span v-if="required" class="ui-form-field__req" aria-hidden="true">*</span>
    </label>
    <slot />
    <span
      v-if="reserveMessage || message"
      :id="messageId"
      class="ui-form-field__message"
      :class="invalid ? 'ui-form-field__error' : 'ui-form-field__hint'"
      :role="invalid ? 'alert' : undefined"
    >{{ message }}</span>
  </div>
</template>

<style scoped>
.ui-form-field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1-5);
  font-family: var(--font-ui);
}
.ui-form-field__label {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: 20px;
  color: var(--color-text-muted);
}
.ui-form-field__req {
  font-weight: var(--weight-regular);
  color: var(--color-danger);
}
.ui-form-field__message {
  min-height: 18px;
  font-size: var(--text-xs);
  line-height: 18px;
}
.ui-form-field__hint { color: var(--color-text-faint); }
.ui-form-field__error { color: var(--color-danger); }
</style>
