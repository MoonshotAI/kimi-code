<script setup lang="ts">
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import type { ManagedQuotaResult, ManagedUserInfo } from '../../../api/types';
import { useAccount } from '../../../client/composables';
import { authStore } from '../../../client/stores';
import PlanUsageCard from '../../../components/settings/PlanUsageCard.vue';
import QuotaResetCardsSection from '../../../components/settings/QuotaResetCardsSection.vue';
import QuotaResetHistoryPage from '../../../components/settings/QuotaResetHistoryPage.vue';
import { useQuotaResetCards } from '../../../composables/useQuotaResetCards';
import { isRcLocation } from '../../../core/lib';
import { Avatar, Badge, Button, Icon } from '../../../ui';
import PlanUpgradeCard from '../PlanUpgradeCard.vue';
import { SettingsRow, SettingsSection } from '../ui';

const props = defineProps<{
  active: boolean;
  signedIn: boolean;
  managedUserInfo?: ManagedUserInfo | null;
  onFetchUsage: () => Promise<ManagedQuotaResult>;
  historyOpen: boolean;
}>();

const emit = defineEmits<{
  login: [];
  logout: [];
  openHistory: [origin: EventTarget | null];
  back: [];
}>();

const { t, locale } = useI18n();
const signedIn = computed(() => props.signedIn);
const rcMode = isRcLocation(window.location);

const accountName = computed(() => {
  if (!signedIn.value) return t('sidebar.notSignedIn');
  return props.managedUserInfo?.nickname || t('sidebar.defaultUserName');
});

const accountLevel = computed(() => props.managedUserInfo?.userLevelName?.trim() ?? '');

const accountSubtitle = computed(() =>
  signedIn.value ? t('settings.signedIn') : t('settings.signedOutHint'),
);

const accountAvatar = computed(() => (signedIn.value ? props.managedUserInfo?.avatar : undefined));

const { managedMembership } = storeToRefs(authStore());

const showPlanUpgrade = computed(() => signedIn.value && managedMembership.value === 'free');
const planUsageCardRef = ref<InstanceType<typeof PlanUsageCard> | null>(null);
const quotaResetPlanUnsupported = computed(
  () => showPlanUpgrade.value || planUsageCardRef.value?.isFreeAccountError === true,
);
const quotaResetAccountKey = computed(
  () => `${props.managedUserInfo?.userId ?? ''}:${props.managedUserInfo?.workspaceName ?? ''}`,
);
const account = useAccount();
const quotaResetCards = useQuotaResetCards({
  api: account,
  signedIn,
  active: computed(() => props.active),
  locale,
  accountKey: quotaResetAccountKey,
  t,
  onQuotaChanged: async () => {
    if (!showPlanUpgrade.value) {
      await planUsageCardRef.value?.reload();
    }
  },
});
</script>

<template>
  <section class="panel">
    <QuotaResetHistoryPage
      v-if="historyOpen"
      :controller="quotaResetCards"
      @back="emit('back')"
    />
    <div v-show="!historyOpen">
      <SettingsSection>
        <SettingsRow class="account-row" lines="two">
          <template #lead>
            <Avatar
              v-if="accountAvatar"
              class="account-avatar"
              :src="accountAvatar"
              size="lg"
              shape="circle"
              aria-hidden="true"
            />
            <Avatar v-else class="account-avatar" size="lg" shape="circle" aria-hidden="true">
              <Icon v-if="!signedIn" class="account-avatar__icon" name="user" aria-hidden="true" />
            </Avatar>
          </template>
          <span class="account-name-row">
            <span class="account-name">{{ accountName }}</span>
            <Badge v-if="accountLevel" class="account-level" size="sm">{{ accountLevel }}</Badge>
          </span>
          <span class="account-sub">{{ accountSubtitle }}</span>
          <template #trail>
            <Button v-if="signedIn && !rcMode" variant="secondary" danger size="md" @click="emit('logout')">{{ t('sidebar.signOut') }}</Button>
            <Button v-else-if="!signedIn" variant="primary" size="md" @click="emit('login')">{{ t('sidebar.signIn') }}</Button>
          </template>
        </SettingsRow>
      </SettingsSection>
      <PlanUpgradeCard v-if="showPlanUpgrade" />
      <PlanUsageCard
        v-else-if="signedIn"
        ref="planUsageCardRef"
        :on-fetch-usage="props.onFetchUsage"
        :active="active && !historyOpen"
      />
      <QuotaResetCardsSection
        v-if="signedIn"
        :controller="quotaResetCards"
        :plan-unsupported="quotaResetPlanUnsupported"
        @open-history="emit('openHistory', $event)"
      />
    </div>
  </section>
</template>

<style scoped>
.account-row :deep(.settings-row__main) {
  gap: var(--space-3);
}
.account-avatar {
  background: var(--color-selected);
}
.account-avatar__icon {
  width: 24px;
  height: 24px;
  color: var(--color-text-faint);
}
.account-name-row {
  display: flex;
  align-items: center;
  gap: var(--space-1-5);
  min-width: 0;
}
.account-level {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.account-name {
  font-size: var(--text-base);
  font-weight: var(--weight-medium);
  line-height: calc(20px * var(--ui-density));
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.account-sub {
  margin-top: 2px;
  font-size: var(--text-xs);
  line-height: calc(18px * var(--ui-density));
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
