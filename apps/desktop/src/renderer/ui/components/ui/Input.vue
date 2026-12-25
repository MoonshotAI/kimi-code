<script setup lang="ts">
import { computed, ref, useAttrs, watch } from 'vue';
import { useKimiI18n } from '../../../i18n';
import Icon from './Icon.vue';
import IconButton from './IconButton.vue';
import SearchClearButton from './SearchClearButton.vue';
import { useFormFieldControl } from './formFieldContext';

export type InputVariant = 'filled' | 'outlined' | 'borderless';
export type InputSize = 'xs' | 'sm' | 'md';

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<{
  modelValue?: string | number;
  size?: InputSize;
  variant?: InputVariant;
  type?: string;
  placeholder?: string;
  disabled?: boolean;
  readonly?: boolean;
  error?: boolean;
  clearable?: boolean;
  showPassword?: boolean;
  prefixIcon?: string;
  clearLabel?: string;
  showPasswordLabel?: string;
  hidePasswordLabel?: string;
  id?: string;
}>(), {
  size: 'md',
  variant: 'filled',
  type: 'text',
});

const emit = defineEmits<{
  'update:modelValue': [value: string];
  input: [value: string];
  change: [value: string];
  focus: [event: FocusEvent];
  blur: [event: FocusEvent];
  keydown: [event: KeyboardEvent];
  clear: [];
}>();

defineSlots<{
  prefix?: () => unknown;
  suffix?: () => unknown;
}>();

const attrs = useAttrs();
const { field, invalid, describedBy } = useFormFieldControl(() => props.error);
const { t } = useKimiI18n();

const el = ref<HTMLInputElement>();
const passwordVisible = ref(false);

watch(() => props.type, () => {
  passwordVisible.value = false;
});

const wrapperClass = computed(() => attrs.class);
const wrapperStyle = computed(() => attrs.style);
const controlAttrs = computed(() =>
  Object.fromEntries(Object.entries(attrs).filter(([key]) => key !== 'class' && key !== 'style')),
);

const resolvedType = computed(() =>
  props.type === 'password' && passwordVisible.value ? 'text' : props.type,
);

const hasValue = computed(() => props.modelValue !== undefined && props.modelValue !== null && String(props.modelValue) !== '');
const showClear = computed(() => props.clearable && hasValue.value && !props.disabled && !props.readonly);
const showPasswordToggle = computed(() => props.showPassword && props.type === 'password' && !props.disabled);
const hasAdornment = computed(() => showClear.value || showPasswordToggle.value);

function onInput(event: Event): void {
  const value = (event.target as HTMLInputElement).value;
  emit('update:modelValue', value);
  emit('input', value);
}

function onChange(event: Event): void {
  emit('change', (event.target as HTMLInputElement).value);
}

function clear(): void {
  emit('update:modelValue', '');
  emit('input', '');
  emit('change', '');
  el.value?.focus();
  emit('clear');
}

function onWrapperMousedown(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    event.preventDefault();
    el.value?.focus();
  }
}

function focus(): void {
  el.value?.focus();
}
function blur(): void {
  el.value?.blur();
}
function select(): void {
  el.value?.select();
}
defineExpose({ focus, blur, select, el });
</script>

<template>
  <div
    class="ui-input"
    :class="[
      `ui-input--${size}`,
      `ui-input--${variant}`,
      {
        'has-error': invalid,
        'is-disabled': disabled,
        'is-readonly': readonly,
        'has-adornment': hasAdornment,
      },
      wrapperClass,
    ]"
    :style="wrapperStyle"
    @mousedown="onWrapperMousedown"
  >
    <span v-if="$slots.prefix || prefixIcon" class="ui-input__prefix" aria-hidden="true">
      <slot name="prefix"><Icon :name="prefixIcon!" size="sm" /></slot>
    </span>
    <input
      v-bind="controlAttrs"
      :id="id ?? field?.controlId"
      ref="el"
      class="ui-input__control"
      :type="resolvedType"
      :value="modelValue"
      :placeholder="placeholder"
      :disabled="disabled"
      :readonly="readonly"
      :aria-invalid="invalid ? 'true' : undefined"
      :aria-describedby="describedBy"
      @input="onInput"
      @change="onChange"
      @focus="emit('focus', $event)"
      @blur="emit('blur', $event)"
      @keydown="emit('keydown', $event)"
    />
    <SearchClearButton v-if="showClear" :size="size === 'xs' ? 'xs' : 'sm'" :label="clearLabel" @click="clear" />
    <IconButton
      v-if="showPasswordToggle"
      size="sm"
      :label="passwordVisible
        ? (hidePasswordLabel ?? t('common.hidePassword'))
        : (showPasswordLabel ?? t('common.showPassword'))"
      @mousedown.prevent
      @click="passwordVisible = !passwordVisible"
    >
      <Icon :name="passwordVisible ? 'eye-off' : 'eye'" size="md" />
    </IconButton>
    <span v-if="$slots.suffix" class="ui-input__suffix"><slot name="suffix" /></span>
  </div>
</template>

<style scoped>
.ui-input {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border-radius: var(--radius-md);
  color: var(--color-text);
  font-family: var(--font-ui);
  font-size: var(--text-base);
  line-height: 20px;
  transition: border-color var(--duration-fast) var(--ease-out),
    box-shadow var(--duration-fast) var(--ease-out),
    background-color var(--duration-fast) var(--ease-out);
}
.ui-input--md { height: 36px; padding: 0 var(--space-3); }
.ui-input--sm { height: var(--space-8); padding: 0 10px; }
.ui-input--xs {
  height: var(--space-6);
  padding: 0 var(--space-2);
  gap: var(--space-1);
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  line-height: 18px;
}
.ui-input.has-adornment.ui-input--md,
.ui-input.has-adornment.ui-input--sm { padding-right: 3px; }
.ui-input.has-adornment.ui-input--xs { padding-right: 2px; }

.ui-input--filled {
  border: 1px solid transparent;
  background: var(--color-hover);
}
.ui-input--outlined {
  border: var(--p-hairline) solid var(--color-line);
  background: transparent;
}
.ui-input--filled:focus-within,
.ui-input--outlined:focus-within { border-color: var(--color-accent); }
.ui-input--outlined:focus-within { box-shadow: inset 0 0 0 0.5px var(--color-accent); }
.ui-input--filled.has-error,
.ui-input--filled.has-error:focus-within,
.ui-input--outlined.has-error,
.ui-input--outlined.has-error:focus-within {
  border-color: var(--color-danger);
  box-shadow: none;
}
.ui-input--filled.is-readonly { background: var(--color-fill-2); }
.ui-input--borderless {
  padding-inline: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.ui-input.is-disabled { opacity: 0.5; cursor: not-allowed; }

.ui-input__control {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  color: inherit;
  font: inherit;
}
.ui-input__control::placeholder { color: var(--color-text-faint); }
.ui-input__control:disabled { cursor: not-allowed; }
.ui-input__control::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }
.ui-input__prefix,
.ui-input__suffix {
  display: inline-flex;
  align-items: center;
  flex: none;
  color: var(--color-text-faint);
}
</style>
