<script setup lang="ts">
import { nextTick, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { Icon, IconButton, Input, isImeKeyEvent, Link, Tooltip } from '../../ui';

const props = withDefaults(defineProps<{ editable: boolean; error?: string }>(), { error: '' });
const id = defineModel<string>({ required: true });
const emit = defineEmits<{ edited: []; cancel: [] }>();

const { t } = useI18n();
const editing = ref(false);
const inputRef = ref<InstanceType<typeof Input>>();

async function startEdit(): Promise<void> {
  editing.value = true;
  await nextTick();
  inputRef.value?.focus();
  inputRef.value?.select();
}

function cancelEdit(): void {
  editing.value = false;
  emit('cancel');
}

function onInputKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || event.defaultPrevented || isImeKeyEvent(event)) return;
  event.preventDefault();
  event.stopPropagation();
  cancelEdit();
}
</script>

<template>
  <div class="pid" :class="{ 'is-editing': editing }">
    <div class="pid-row">
      <span class="pid-label">{{ t('providers.fieldProviderId') }}</span>
      <Tooltip :text="t('providers.providerIdHint')">
        <span class="pid-info" tabindex="0" :aria-label="t('providers.providerIdHint')">
          <Icon name="info" size="md" />
        </span>
      </Tooltip>
      <div v-if="editing" class="pid-edit">
        <div class="pid-edit-field">
          <Input
            ref="inputRef"
            v-model="id"
            size="sm"
            :aria-label="t('providers.fieldProviderId')"
            :error="props.error !== ''"
            autocomplete="off"
            spellcheck="false"
            @input="emit('edited')"
            @keydown="onInputKeydown"
          />
          <p v-if="props.error !== ''" class="pid-error">{{ props.error }}</p>
        </div>
        <Link variant="muted" class="pid-cancel" @click="cancelEdit">
          {{ t('common.cancel') }}
        </Link>
      </div>
      <template v-else>
        <span class="pid-value">{{ id }}</span>
        <IconButton
          v-if="props.editable"
          size="inline"
          :label="t('providers.editProviderId')"
          :tooltip="t('providers.editProviderId')"
          @click="startEdit"
        >
          <Icon name="pencil" size="md" />
        </IconButton>
      </template>
    </div>
    <p v-if="!editing && props.error !== ''" class="pid-error">{{ props.error }}</p>
  </div>
</template>

<style scoped>
.pid {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: calc(18px * var(--ui-density));
  color: var(--color-text-muted);
}
.pid-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 18px;
}
.pid.is-editing .pid-row { align-items: flex-start; }
.pid-label {
  display: inline-flex;
  align-items: center;
  flex: none;
  color: var(--color-text-faint);
}
.pid-info {
  display: inline-flex;
  align-items: center;
  flex: none;
  color: var(--color-text-faint);
  cursor: help;
}
.pid-info:hover,
.pid-info:focus-visible { color: var(--color-text-muted); }
.pid.is-editing .pid-label,
.pid.is-editing .pid-info { height: var(--space-8); }
.pid-edit {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  flex: 1;
  min-width: 0;
}
.pid-edit-field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  width: 220px;
  max-width: 100%;
}
.pid-cancel {
  flex: none;
  height: var(--space-8);
  font-size: var(--text-base);
  line-height: calc(20px * var(--ui-density));
  white-space: nowrap;
}
.pid-cancel:hover {
  text-decoration: underline;
  text-underline-offset: 2px;
}
.pid-value {
  color: var(--color-text);
  word-break: break-all;
}
.pid-error {
  margin: 0;
  color: var(--color-danger);
}
</style>
