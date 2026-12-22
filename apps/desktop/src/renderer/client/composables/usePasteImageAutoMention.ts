
import { ref } from 'vue';
import { safeGetString, safeSetString } from '@moonshot-ai/app-core/lib';

const KEY_PASTE_IMAGE_AUTO_MENTION = 'kimi-web.paste-image-auto-mention';

function loadPasteImageAutoMention(): boolean {
  return safeGetString(KEY_PASTE_IMAGE_AUTO_MENTION) === '1';
}

const pasteImageAutoMention = ref<boolean>(loadPasteImageAutoMention());

function setPasteImageAutoMention(on: boolean): void {
  pasteImageAutoMention.value = on;
  safeSetString(KEY_PASTE_IMAGE_AUTO_MENTION, on ? '1' : '0');
}

export function usePasteImageAutoMention() {
  return {
    pasteImageAutoMention,
    setPasteImageAutoMention,
  };
}
