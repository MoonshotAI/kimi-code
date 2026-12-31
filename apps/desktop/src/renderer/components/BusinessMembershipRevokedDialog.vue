<script setup lang="ts">
import { ref } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { Button, Dialog } from '../ui';
import { authStore } from '../client/stores';

const emit = defineEmits<{
  relogin: [];
}>();

const { t } = useI18n();
const { businessMembershipRevokedOpen } = storeToRefs(authStore());
const { acknowledgeBusinessMembershipRevoked } = authStore();
const acknowledging = ref(false);

async function onConfirm(): Promise<void> {
  if (acknowledging.value) return;
  acknowledging.value = true;
  try {
    const cleared = await acknowledgeBusinessMembershipRevoked();
    if (cleared) {
      emit('relogin');
    }
  } finally {
    acknowledging.value = false;
  }
}
</script>

<template>
  <Dialog
    :open="businessMembershipRevokedOpen"
    :title="t('account.membershipRevokedTitle')"
    :close-on-overlay="false"
    :close-on-esc="false"
    hide-close
    size="sm"
    level="grouped"
    panel-class="membership-revoked-dialog"
    @update:open="() => {}"
  >
    <p class="membership-revoked-body" @keydown.stop>
      {{ t('account.membershipRevokedBody') }}
    </p>
    <template #foot>
      <Button variant="primary" class="membership-revoked-confirm" :disabled="acknowledging" @click="void onConfirm()">
        {{ t('account.membershipRevokedConfirm') }}
      </Button>
    </template>
  </Dialog>
</template>

<style scoped>
:global(.ui-dialog__overlay:has(> .membership-revoked-dialog)) {
  background: var(--color-scrim);
}
:global(.ui-dialog.membership-revoked-dialog) {
  border-radius: 20px;
}
:global(.membership-revoked-dialog .ui-dialog__head) {
  padding: 16px 16px 0;
}
:global(.membership-revoked-dialog .ui-dialog__title) {
  line-height: 24px;
}
:global(.membership-revoked-dialog .ui-dialog__body) {
  padding: 16px 16px 0;
}
:global(.membership-revoked-dialog .ui-dialog__foot) {
  padding: 16px;
}
.membership-revoked-body {
  margin: 0;
  color: var(--color-text);
  font-size: var(--text-base);
  line-height: 20px;
  overflow-wrap: anywhere;
}
.membership-revoked-confirm {
  min-width: 62px;
  height: 32px;
  padding: 0 10px;
  border-radius: 10px;
  font-size: var(--text-base);
}
@media (max-width: 640px) {
  :global(.ui-dialog.membership-revoked-dialog) {
    border-radius: 20px 20px 0 0;
  }
}
</style>
