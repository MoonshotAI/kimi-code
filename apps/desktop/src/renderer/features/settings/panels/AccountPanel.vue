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
import { Avatar, Badge, Button } from '../../../ui';
import PlanUpgradeCard from '../PlanUpgradeCard.vue';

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
      <section class="sec">
        <h3 class="sec-title">{{ t('settings.account') }}</h3>
        <div class="settings-group">
        <div class="account-row">
          <Avatar :src="props.managedUserInfo?.avatar" size="lg" shape="circle" aria-hidden="true" />
          <span class="account-meta">
            <span class="account-name-row">
              <span class="account-name">{{ accountName }}</span>
              <Badge v-if="accountLevel" class="account-level" variant="neutral" size="sm">{{ accountLevel }}</Badge>
            </span>
            <span class="account-sub">{{ accountSubtitle }}</span>
          </span>
          <Button v-if="signedIn && !rcMode" variant="secondary" danger @click="emit('logout')">{{ t('sidebar.signOut') }}</Button>
          <Button v-else-if="!signedIn" variant="primary" @click="emit('login')">{{ t('sidebar.signIn') }}</Button>
        </div>
        </div>
      </section>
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

<style scoped src="../settings-common.css"></style>

<style scoped>
.sec { padding: var(--space-4) 0; }
.account-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-4);
}
.account-name-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}
.account-level {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.account-meta {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}
.account-name {
  font-family: var(--font-ui);
  font-size: var(--text-sm);
  font-weight: var(--weight-medium);
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.account-sub {
  font-family: var(--font-ui);
  font-size: var(--text-xs);
  line-height: var(--leading-tight);
  color: var(--color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 640px) {
  .settings-group { margin-inline: 0; }
}
</style>
