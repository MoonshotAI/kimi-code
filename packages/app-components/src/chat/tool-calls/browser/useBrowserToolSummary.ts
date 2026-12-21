import { computed, inject, toValue, type MaybeRefOrGetter } from 'vue';
import { useI18n } from 'vue-i18n';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import { BrowserToolContextKey } from '../browserToolContext';
import { browserToolGlyph, browserToolPresentation, browserToolReceipt } from '../browserToolPresentation';

export function useBrowserToolSummary(tool: MaybeRefOrGetter<ToolCall>) {
  const { t } = useI18n();
  const contexts = inject(BrowserToolContextKey, undefined);
  const context = computed(() => contexts?.value.get(toValue(tool)) ?? {});
  const presentation = computed(() => browserToolPresentation(toValue(tool), context.value, t));
  const glyph = computed(() => browserToolGlyph(toValue(tool)));
  const receiptId = computed(() => browserToolReceipt(toValue(tool)));
  return { context, presentation, glyph, receiptId };
}
