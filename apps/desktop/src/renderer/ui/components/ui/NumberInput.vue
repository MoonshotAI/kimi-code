<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useKimiI18n } from '../../../i18n';
import Icon from './Icon.vue';
import TooltipBubble from './TooltipBubble.vue';
import { useFormFieldControl } from './formFieldContext';
import { useSplitAttrs } from '../../composables/useSplitAttrs';

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<{
  modelValue?: number | null;
  min?: number;
  max?: number;
  step?: number;
  size?: 'sm' | 'md';
  placeholder?: number;
  disabled?: boolean;
  readonly?: boolean;
  error?: boolean;
  id?: string;
}>(), {
  modelValue: null,
  min: Number.NEGATIVE_INFINITY,
  max: Number.POSITIVE_INFINITY,
  step: 1,
  size: 'md',
});

const emit = defineEmits<{
  'update:modelValue': [value: number | null];
  change: [value: number | null];
  focus: [event: FocusEvent];
  blur: [event: FocusEvent];
}>();

const { field, invalid, describedBy } = useFormFieldControl(() => props.error);
const { wrapperClass, wrapperStyle, controlAttrs } = useSplitAttrs();
const { t } = useKimiI18n();

const el = ref<HTMLInputElement>();
const decEl = ref<HTMLButtonElement>();
const incEl = ref<HTMLButtonElement>();
const current = ref<number | null>(props.modelValue);
const text = ref(format(props.modelValue));
const editing = ref(false);

watch(
  () => props.modelValue,
  (value) => {
    current.value = value;
    if (!editing.value) text.value = format(value);
  },
);

function format(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

function clamp(value: number): number {
  return Math.min(props.max, Math.max(props.min, value));
}

const effective = computed(() => current.value ?? props.placeholder ?? null);
const atMin = computed(() => effective.value !== null && effective.value <= props.min);
const atMax = computed(() => effective.value !== null && effective.value >= props.max);
const stepLocked = computed(() => Boolean(props.disabled || props.readonly));

function set(value: number | null): boolean {
  text.value = format(value);
  if (value === current.value) return false;
  current.value = value;
  emit('update:modelValue', value);
  return true;
}

function stepBy(direction: 1 | -1): void {
  if (stepLocked.value) return;
  const base = effective.value ?? (direction > 0 ? props.min : props.max);
  const next = Number.isFinite(base) ? clamp(base + direction * props.step) : 0;
  set(Number.isFinite(next) ? next : 0);
}

function commit(): void {
  const raw = text.value.trim();
  if (raw === '') {
    if (set(null)) emit('change', null);
    return;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) {
    text.value = format(current.value);
    return;
  }
  const next = clamp(n);
  if (set(next)) emit('change', next);
}

function onInput(event: Event): void {
  editing.value = true;
  text.value = (event.target as HTMLInputElement).value;
}

function onFocus(event: FocusEvent): void {
  emit('focus', event);
}

function onBlur(event: FocusEvent): void {
  editing.value = false;
  commit();
  emit('blur', event);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    editing.value = false;
    commit();
  } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault();
    if (editing.value) {
      editing.value = false;
      commit();
    }
    stepBy(event.key === 'ArrowUp' ? 1 : -1);
  } else if (event.key === 'Escape' && editing.value) {
    event.preventDefault();
    editing.value = false;
    text.value = format(current.value);
  }
}

function focus(): void {
  el.value?.focus();
}
function blur(): void {
  el.value?.blur();
}
defineExpose({ focus, blur, el });
</script>

<template>
  <div
    class="ui-number-input ui-field-shell"
    :class="[
      `ui-number-input--${size}`,
      {
        'has-error': invalid,
        'is-disabled': disabled,
        'is-readonly': readonly,
      },
      wrapperClass,
    ]"
    :style="wrapperStyle"
  >
    <button
      ref="decEl"
      type="button"
      class="ui-number-input__step"
      tabindex="-1"
      :disabled="stepLocked || atMin"
      :aria-label="t('common.decrease')"
      @mousedown.prevent
      @click="stepBy(-1)"
    >
      <Icon class="ui-number-input__minus" name="minus" size="md" />
      <TooltipBubble :target="decEl ?? null" :text="t('common.decrease')" />
    </button>
    <input
      v-bind="controlAttrs"
      :id="id ?? field?.controlId"
      ref="el"
      class="ui-number-input__field"
      type="text"
      inputmode="decimal"
      role="spinbutton"
      :value="text"
      :placeholder="placeholder === undefined ? undefined : String(placeholder)"
      :disabled="disabled"
      :readonly="readonly"
      :aria-invalid="invalid ? 'true' : undefined"
      :aria-describedby="describedBy"
      :aria-valuenow="effective ?? undefined"
      :aria-valuemin="Number.isFinite(min) ? min : undefined"
      :aria-valuemax="Number.isFinite(max) ? max : undefined"
      @input="onInput"
      @focus="onFocus"
      @blur="onBlur"
      @keydown="onKeydown"
    />
    <button
      ref="incEl"
      type="button"
      class="ui-number-input__step"
      tabindex="-1"
      :disabled="stepLocked || atMax"
      :aria-label="t('common.increase')"
      @mousedown.prevent
      @click="stepBy(1)"
    >
      <Icon name="plus" size="md" />
      <TooltipBubble :target="incEl ?? null" :text="t('common.increase')" />
    </button>
  </div>
</template>

<style scoped src="./field-shell.css"></style>

<style scoped>
.ui-number-input {
  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  width: 96px;
  min-width: 0;
  padding: 2px;
  border: 1px solid transparent;
  background: var(--color-hover);
}
.ui-number-input--sm { height: var(--space-8); }
.ui-number-input--md { height: 36px; }
.ui-number-input:hover:not(.is-disabled):not(.is-readonly) { background: var(--color-selected); }
.ui-number-input:focus-within { border-color: var(--color-accent); }
.ui-number-input.has-error,
.ui-number-input.has-error:focus-within { border-color: var(--color-danger); }
.ui-number-input.is-readonly { background: var(--color-fill-2); }
.ui-number-input.is-disabled { opacity: 0.5; cursor: not-allowed; }
.ui-number-input__field {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  color: inherit;
  font: inherit;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.ui-number-input__field::placeholder { color: var(--color-text-faint); }
.ui-number-input__field:disabled { cursor: not-allowed; }
.ui-number-input__step {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--icon-button-sm);
  height: var(--icon-button-sm);
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
  transition: var(--motion-hover);
}
.ui-number-input__step:hover:not(:disabled) { background: var(--color-selected-hover); color: var(--color-text); }
.ui-number-input__step:focus,
.ui-number-input__step:focus-visible { outline: none; }
.ui-number-input__step:disabled { opacity: 0.4; cursor: not-allowed; }
.ui-number-input.is-disabled .ui-number-input__step:disabled { opacity: 1; }
</style>
