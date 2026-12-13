import { ref } from 'vue';
import { safeGetString, safeSetString } from '@moonshot-ai/app-core/lib';

const KEY_INLINE_SLASH_TRIGGER = 'kimi-web.inline-slash-trigger';

function parseInlineSlashTrigger(raw: string | null): boolean {
  return raw !== '0';
}

const inlineSlashTrigger = ref<boolean>(parseInlineSlashTrigger(safeGetString(KEY_INLINE_SLASH_TRIGGER)));

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key === KEY_INLINE_SLASH_TRIGGER) {
      inlineSlashTrigger.value = parseInlineSlashTrigger(event.newValue);
    }
  });
}

function setInlineSlashTrigger(on: boolean): void {
  inlineSlashTrigger.value = on;
  safeSetString(KEY_INLINE_SLASH_TRIGGER, on ? '1' : '0');
}

export function useInlineSlashTrigger() {
  return {
    inlineSlashTrigger,
    setInlineSlashTrigger,
  };
}
