import { computed, onUnmounted, ref, watch, type ComputedRef } from 'vue';
import { useI18n } from 'vue-i18n';
import type { AppNotice } from '../core/api';
import { dismissToastByKey, onToast, type ToastEvent } from '../client/client';
import { warningsStore, warningKey } from '../client/stores';
import { dockHeightPx } from '../client/lib';
import type { ToastOptions, ToastPosition, ToastVariant } from '../ui';

export function toastTransitionName(position: ToastPosition): string {
  if (position === 'bottom-right') return 'app-toast-right';
  return position.startsWith('top') ? 'app-toast-top' : 'app-toast-bottom';
}

export interface AppToastGroupItem {
  key: string;
  options: ToastOptions;
  close: () => void;
}

export interface AppToastGroup {
  position: ToastPosition;
  items: AppToastGroupItem[];
}

interface CommandItem {
  id: number;
  key?: number;
  options: ToastOptions;
}

interface NoticeItem {
  id: number;
  key: string;
  warning: AppNotice;
}

export const APP_TOAST_POSITIONS: readonly ToastPosition[] = [
  'top-center',
  'top-right',
  'bottom-center',
  'bottom-right',
];

function noticeVariant(warning: AppNotice): ToastVariant {
  if (warning.severity === 'error') return 'danger';
  if (warning.severity === 'success') return 'success';
  if (warning.severity === 'info') return 'info';
  return 'warning';
}

export function useAppToastGroups(): {
  groups: ComputedRef<AppToastGroup[]>;
  dockHeightPx: typeof dockHeightPx;
  dockStyle: ComputedRef<Record<string, string> | undefined>;
  locale: ComputedRef<string>;
} {
  const { t, locale: rawLocale } = useI18n();
  const locale = computed<string>(() => rawLocale.value);

  let nextCommandId = 1;
  const commandItems = ref<CommandItem[]>([]);

  function removeCommand(id: number): void {
    commandItems.value = commandItems.value.filter((item) => item.id !== id);
  }

  function closeCommand(id: number): void {
    const item = commandItems.value.find((candidate) => candidate.id === id);
    if (!item) return;
    removeCommand(id);
    if (item.key !== undefined) dismissToastByKey(item.key);
  }

  const offToast = onToast((event: ToastEvent) => {
    if (event.type === 'dismiss') {
      const item = commandItems.value.find((candidate) => candidate.key === event.key);
      if (item) removeCommand(item.id);
      return;
    }
    const options = event.options;
    if (!options) return;
    const mode = options.mode ?? 'stack';
    const position = options.position ?? 'top-center';
    if (mode === 'replace') {
      const isReplaced = (item: CommandItem): boolean =>
        (item.options.mode ?? 'stack') === 'replace' && (item.options.position ?? 'top-center') === position;
      const replacedKeys = commandItems.value.filter(isReplaced).map((item) => item.key);
      commandItems.value = commandItems.value.filter((item) => !isReplaced(item));
      for (const key of replacedKeys) {
        if (key !== undefined) dismissToastByKey(key);
      }
    }
    commandItems.value = [...commandItems.value, { id: nextCommandId++, key: event.key, options }];
  });
  onUnmounted(offToast);

  let nextNoticeId = 1;
  const noticeItems = ref<NoticeItem[]>([]);

  watch(
    () => warningsStore().warnings,
    (next) => {
      const unmatched = [...noticeItems.value];
      noticeItems.value = next.map((warning) => {
        const key = warningKey(warning);
        const at = unmatched.findIndex((item) => item.key === key);
        const reused = at === -1 ? undefined : unmatched.splice(at, 1)[0];
        if (reused) {
          reused.warning = warning;
          return reused;
        }
        return { id: nextNoticeId++, key, warning };
      });
    },
    { immediate: true, flush: 'post' },
  );

  function closeNotice(item: NoticeItem): void {
    noticeItems.value = noticeItems.value.filter((current) => current.id !== item.id);
    warningsStore().dismissWarning(item.warning);
  }

  function noticeOptions(warning: AppNotice): ToastOptions {
    return {
      variant: noticeVariant(warning),
      title: warning.title,
      message: warning.message ?? '',
      details: warning.details,
      copyLink: warning.copyLink,
      dismissLabel: t('warnings.dismiss'),
      position: warning.position,
      ...(warning.persistent === true ? { duration: 0 } : {}),
    };
  }

  const groups = computed<AppToastGroup[]>(() =>
    APP_TOAST_POSITIONS.map((position) => {
      const items: AppToastGroupItem[] = [];
      for (const item of commandItems.value) {
        if ((item.options.position ?? 'top-center') !== position) continue;
        items.push({
          key: `c${item.id}`,
          options: item.options,
          close: () => closeCommand(item.id),
        });
      }
      for (const item of noticeItems.value) {
        const options = noticeOptions(item.warning);
        if ((options.position ?? 'top-center') !== position) continue;
        items.push({
          key: `n${item.id}`,
          options,
          close: () => closeNotice(item),
        });
      }
      return { position, items };
    }),
  );

  const dockStyle = computed(() =>
    dockHeightPx.value !== null && dockHeightPx.value !== undefined
      ? { '--dock-h': `${dockHeightPx.value}px` }
      : undefined,
  );

  return { groups, dockHeightPx, dockStyle, locale };
}
