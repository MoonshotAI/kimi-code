<script setup lang="ts">
import { computed, provide, useId } from 'vue';
import { FormFieldContextKey } from './formFieldContext';

const props = withDefaults(defineProps<{
  label?: string;
  required?: boolean;
  hint?: string;
  error?: string;
  reserveMessage?: boolean;
  group?: boolean;
}>(), {
  reserveMessage: true,
  group: false,
});

const uid = useId();
const controlId = `${uid}-control`;
const labelId = `${uid}-label`;
const messageId = `${uid}-message`;

const invalid = computed(() => Boolean(props.error));
const message = computed(() => props.error || props.hint || '');
const describedBy = computed(() => (message.value ? messageId : undefined));

if (!props.group) {
  provide(FormFieldContextKey, { controlId, messageId, describedBy, invalid });
}
</script>

<template>
  <div
    class="ui-form-field"
    :class="{ 'has-error': invalid }"
    :role="group ? 'group' : undefined"
    :aria-labelledby="group && label ? labelId : undefined"
  >
    <span v-if="group && label" :id="labelId" class="ui-form-field__label">
      {{ label }}<span v-if="required" class="ui-form-field__req" aria-hidden="true">*</span>
    </span>
    <label v-else-if="label" class="ui-form-field__label" :for="controlId">
      {{ label }}<span v-if="required" class="ui-form-field__req" aria-hidden="true">*</span><slot name="label-suffix" />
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
