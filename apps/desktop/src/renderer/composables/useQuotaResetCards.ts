import { computed, ref, watch, type ComputedRef, type Ref } from 'vue';
import type {
  QuotaResetCard,
  QuotaResetCardActionOptions,
  QuotaResetCardEligibilityResult,
  QuotaResetCardsQuery,
  QuotaResetCardsResult,
  QuotaResetCardUseResult,
} from '../api/types';
import {
  isQuotaResetBusinessErrorCode,
  quotaResetApiLanguage,
  type UsageTranslator,
} from '@moonshot-ai/app-core/lib';
import { toast } from '@moonshot-ai/app-client/client';

const DEFAULT_HISTORY_PAGE_SIZE = 20;

export interface QuotaResetCardsApi {
  listQuotaResetCards?: (query?: QuotaResetCardsQuery) => Promise<QuotaResetCardsResult>;
  getQuotaResetCardEligibility?: (
    cardId: string,
    options?: QuotaResetCardActionOptions,
  ) => Promise<QuotaResetCardEligibilityResult>;
  useQuotaResetCard?: (
    cardId: string,
    options?: QuotaResetCardActionOptions,
  ) => Promise<QuotaResetCardUseResult>;
}

export interface UseQuotaResetCardsOptions {
  api: QuotaResetCardsApi;
  signedIn: ComputedRef<boolean> | Ref<boolean>;
  active: ComputedRef<boolean> | Ref<boolean>;
  locale: ComputedRef<string> | Ref<string>;
  accountKey?: ComputedRef<string>;
  t: UsageTranslator;
  onQuotaChanged?: () => void | Promise<void>;
}

export interface QuotaResetCardsController {
  loading: Readonly<Ref<boolean>>;
  loaded: Readonly<Ref<boolean>>;
  loadError: Readonly<Ref<string | null>>;
  availableCards: Readonly<Ref<readonly QuotaResetCard[]>>;
  historyCards: Readonly<Ref<readonly QuotaResetCard[]>>;
  nextPageToken: Readonly<Ref<string | undefined>>;
  loadingMoreHistory: Readonly<Ref<boolean>>;
  eligibilityUnsupported: Readonly<Ref<boolean>>;
  checkingCardId: Readonly<Ref<string | null>>;
  confirmCard: Readonly<Ref<QuotaResetCard | null>>;
  submittingUse: Readonly<Ref<boolean>>;
  noQuotaCard: Readonly<Ref<QuotaResetCard | null>>;
  reload: () => Promise<void>;
  loadMoreHistory: () => Promise<void>;
  requestUseCard: (card: QuotaResetCard) => Promise<void>;
  confirmUseCard: () => Promise<void>;
  dismissConfirm: () => void;
  dismissNoQuota: () => void;
}

export function useQuotaResetCards(options: UseQuotaResetCardsOptions): QuotaResetCardsController {
  const loading = ref(false);
  const loaded = ref(false);
  const loadError = ref<string | null>(null);
  const availableCards = ref<readonly QuotaResetCard[]>([]);
  const historyCards = ref<readonly QuotaResetCard[]>([]);
  const nextPageToken = ref<string | undefined>(undefined);
  const loadingMoreHistory = ref(false);
  const eligibilityUnsupported = ref(false);
  const checkingCardId = ref<string | null>(null);
  const confirmCard = ref<QuotaResetCard | null>(null);
  const submittingUse = ref(false);
  const noQuotaCard = ref<QuotaResetCard | null>(null);

  let loadGeneration = 0;

  const language = computed(() => quotaResetApiLanguage(options.locale.value));

  function clearState(): void {
    loadGeneration++;
    loading.value = false;
    loaded.value = false;
    loadError.value = null;
    availableCards.value = [];
    historyCards.value = [];
    nextPageToken.value = undefined;
    loadingMoreHistory.value = false;
    eligibilityUnsupported.value = false;
    checkingCardId.value = null;
    confirmCard.value = null;
    submittingUse.value = false;
    noQuotaCard.value = null;
  }

  async function prefetchPlanSupport(firstCardId: string, generation: number): Promise<void> {
    if (typeof options.api.getQuotaResetCardEligibility !== 'function') return;
    const res = await options.api.getQuotaResetCardEligibility(firstCardId, {
      language: language.value,
    });
    if (generation !== loadGeneration) return;
    if (res.kind === 'ok') {
      eligibilityUnsupported.value = !res.usable && res.reason === 'not_paid_member';
    } else if (res.errorCode === 'REASON_QUOTA_RESET_NOT_PAID_MEMBER') {
      eligibilityUnsupported.value = true;
    }
  }

  async function load(opts?: { silent?: boolean }): Promise<void> {
    if (!options.signedIn.value) {
      clearState();
      return;
    }
    if (typeof options.api.listQuotaResetCards !== 'function') return;
    const generation = ++loadGeneration;
    const silent = opts?.silent === true && loaded.value;
    if (!silent) {
      loading.value = true;
      loadError.value = null;
    }
    try {
      const res = await options.api.listQuotaResetCards({
        pageSize: DEFAULT_HISTORY_PAGE_SIZE,
        language: language.value,
      });
      if (generation !== loadGeneration) return;
      if (res.kind === 'error') {
        if (!silent) {
          loadError.value = res.message || options.t('settings.quotaReset.loadFailed');
        }
        return;
      }
      availableCards.value = res.availableCards;
      historyCards.value = res.historyCards;
      nextPageToken.value = res.nextPageToken;
      loadError.value = null;
      loaded.value = true;
      const first = res.availableCards[0];
      if (first !== undefined) {
        void prefetchPlanSupport(first.id, generation);
      } else {
        eligibilityUnsupported.value = false;
      }
    } finally {
      if (generation === loadGeneration && !silent) {
        loading.value = false;
      }
    }
  }

  async function reload(): Promise<void> {
    await load();
  }

  async function loadMoreHistory(): Promise<void> {
    const token = nextPageToken.value;
    if (
      !token ||
      loadingMoreHistory.value ||
      !options.signedIn.value ||
      typeof options.api.listQuotaResetCards !== 'function'
    ) {
      return;
    }
    const generation = loadGeneration;
    loadingMoreHistory.value = true;
    try {
      const res = await options.api.listQuotaResetCards({
        pageSize: DEFAULT_HISTORY_PAGE_SIZE,
        pageToken: token,
        language: language.value,
      });
      if (generation !== loadGeneration) return;
      if (res.kind === 'error') {
        toast({
          layout: 'bar',
          mode: 'replace',
          variant: 'danger',
          title:
            isQuotaResetBusinessErrorCode(res.errorCode) && res.message
              ? res.message
              : options.t('settings.quotaReset.loadFailed'),
        });
        return;
      }
      availableCards.value = res.availableCards;
      const existingIds = new Set(historyCards.value.map((item) => item.id));
      const appended = res.historyCards.filter((item) => !existingIds.has(item.id));
      historyCards.value = [...historyCards.value, ...appended];
      nextPageToken.value = res.nextPageToken;
    } finally {
      if (generation === loadGeneration) {
        loadingMoreHistory.value = false;
      }
    }
  }

  async function requestUseCard(card: QuotaResetCard): Promise<void> {
    if (
      checkingCardId.value !== null ||
      submittingUse.value ||
      !options.signedIn.value ||
      typeof options.api.getQuotaResetCardEligibility !== 'function'
    ) {
      return;
    }
    const generation = loadGeneration;
    checkingCardId.value = card.id;
    try {
      const res = await options.api.getQuotaResetCardEligibility(card.id, {
        language: language.value,
      });
      if (generation !== loadGeneration) return;
      if (res.kind === 'error') {
        if (res.errorCode === 'REASON_QUOTA_RESET_NOT_PAID_MEMBER') {
          eligibilityUnsupported.value = true;
          return;
        }
        toast({
          layout: 'bar',
          mode: 'replace',
          variant: 'danger',
          title:
            isQuotaResetBusinessErrorCode(res.errorCode) && res.message
              ? res.message
              : options.t('settings.quotaReset.toastUnavailable'),
        });
        if (
          res.errorCode === 'REASON_QUOTA_RESET_CARD_EXPIRED' ||
          res.errorCode === 'REASON_QUOTA_RESET_CARD_USED' ||
          res.errorCode === 'REASON_QUOTA_RESET_CARD_NOT_FOUND'
        ) {
          void load({ silent: true });
        }
        return;
      }
      if (res.usable) {
        eligibilityUnsupported.value = false;
        confirmCard.value = card;
        return;
      }
      if (res.reason === 'no_quota_used') {
        noQuotaCard.value = card;
        return;
      }
      if (res.reason === 'not_paid_member') {
        eligibilityUnsupported.value = true;
        return;
      }
      toast({
        layout: 'bar',
        mode: 'replace',
        variant: 'danger',
        title: options.t('settings.quotaReset.toastUnavailable'),
      });
      if (res.reason === 'card_expired' || res.reason === 'card_used') {
        void load({ silent: true });
      }
    } finally {
      if (checkingCardId.value === card.id) {
        checkingCardId.value = null;
      }
    }
  }

  async function confirmUseCard(): Promise<void> {
    const card = confirmCard.value;
    if (
      card === null ||
      submittingUse.value ||
      !options.signedIn.value ||
      typeof options.api.useQuotaResetCard !== 'function'
    ) {
      return;
    }
    const generation = loadGeneration;
    submittingUse.value = true;
    try {
      const res = await options.api.useQuotaResetCard(card.id, {
        language: language.value,
      });
      if (generation !== loadGeneration) return;
      if (res.kind === 'error') {
        submittingUse.value = false;
        toast({
          layout: 'bar',
          mode: 'replace',
          variant: 'danger',
          title:
            isQuotaResetBusinessErrorCode(res.errorCode) && res.message
              ? res.message
              : options.t('settings.quotaReset.toastFailed'),
        });
        return;
      }
      submittingUse.value = false;
      confirmCard.value = null;
      if (!res.quotaRefreshed && res.card.status === 'used') {
        availableCards.value = availableCards.value.filter((item) => item.id !== card.id);
        historyCards.value = [
          res.card,
          ...historyCards.value.filter((item) => item.id !== res.card.id),
        ];
      }
      toast({
        layout: 'bar',
        mode: 'replace',
        variant: 'success',
        title: options.t(
          res.quotaRefreshed
            ? 'settings.quotaReset.toastQuotaRefreshed'
            : 'settings.quotaReset.toastSuccess',
        ),
      });
      await Promise.all([load({ silent: true }), Promise.resolve(options.onQuotaChanged?.())]);
    } catch {
      if (generation === loadGeneration) {
        submittingUse.value = false;
        toast({
          layout: 'bar',
          mode: 'replace',
          variant: 'danger',
          title: options.t('settings.quotaReset.toastFailed'),
        });
      }
    }
  }

  function dismissConfirm(): void {
    if (submittingUse.value) return;
    confirmCard.value = null;
  }

  function dismissNoQuota(): void {
    noQuotaCard.value = null;
  }

  watch(
    [() => options.signedIn.value, () => options.active.value],
    ([isSignedIn, isActive]) => {
      if (!isSignedIn) {
        clearState();
        return;
      }
      if (isActive && !loaded.value && !loading.value) {
        void load();
      }
    },
    { immediate: true },
  );

  watch(language, () => {
    if (!options.signedIn.value) return;
    if (options.active.value || loaded.value) {
      void load({ silent: true });
    }
  });

  if (options.accountKey !== undefined) {
    watch(options.accountKey, () => {
      if (!options.signedIn.value) return;
      loaded.value = false;
      if (options.active.value) {
        void load();
      }
    });
  }

  return {
    loading,
    loaded,
    loadError,
    availableCards,
    historyCards,
    nextPageToken,
    loadingMoreHistory,
    eligibilityUnsupported,
    checkingCardId,
    confirmCard,
    submittingUse,
    noQuotaCard,
    reload,
    loadMoreHistory,
    requestUseCard,
    confirmUseCard,
    dismissConfirm,
    dismissNoQuota,
  };
}
