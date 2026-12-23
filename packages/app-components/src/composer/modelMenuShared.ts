import type { ComponentPublicInstance } from 'vue';
import type { AppModel } from '@moonshot-ai/app-core/api';
import type { ModelSelectMenuAction } from '@moonshot-ai/app-core/model-select-menu';
import { modelThinkingAvailability, segmentsFor } from '@moonshot-ai/app-core/lib';
import type { ModelSearchTextRange, modelCapabilityItems } from '@moonshot-ai/app-client/lib';

type Translate = (key: string, params?: Record<string, unknown>) => string;

export interface SearchHighlightPart {
  text: string;
  matched: boolean;
}

export interface ModelSelectMenuEmits {
  action: [action: ModelSelectMenuAction];
  dismiss: [];
}

export function trackRowElement(rowElements: Map<string, HTMLElement>, key: string): (el: unknown) => void {
  return (el) => {
    const node: unknown = el instanceof HTMLElement ? el : (el as ComponentPublicInstance | null)?.$el;
    if (node instanceof HTMLElement) rowElements.set(key, node);
    else rowElements.delete(key);
  };
}

export function supportsThinkingSubmenu(model: AppModel): boolean {
  return modelThinkingAvailability(model) !== 'unsupported' && segmentsFor(model).length > 0;
}

export function highlightSearchText(text: string, ranges: readonly ModelSearchTextRange[]): SearchHighlightPart[] {
  if (ranges.length === 0) return [{ text, matched: false }];
  const parts: SearchHighlightPart[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) parts.push({ text: text.slice(cursor, range.start), matched: false });
    parts.push({ text: text.slice(range.start, range.end), matched: true });
    cursor = range.end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), matched: false });
  return parts;
}

export function modelCapabilityText(item: ReturnType<typeof modelCapabilityItems>[number], t: Translate): string {
  switch (item.kind) {
    case 'context':
      return t('model.capabilityContext', { size: item.size });
    case 'image':
      return t('model.capabilityImageInput');
    case 'tool':
      return t('model.capabilityToolUse');
    case 'thinking':
      return t('model.capabilityThinking');
    case 'always-thinking':
      return t('model.capabilityAlwaysThinking');
  }
}

const RETIREMENT_DATE_FORMAT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

export interface ModelRetirement {
  target: AppModel;
  date?: string;
}

export function modelRetirement(model: AppModel, models: readonly AppModel[], locale: string): ModelRetirement | undefined {
  const upgrade = model.upgrade;
  if (upgrade === undefined || upgrade.model === model.id) return undefined;
  const target = models.find((candidate) => candidate.id === upgrade.model && candidate.provider === model.provider);
  if (target === undefined) return undefined;
  const retirementAt = upgrade.retirementAt === undefined ? Number.NaN : Date.parse(upgrade.retirementAt);
  if (!Number.isFinite(retirementAt)) return { target };
  return { target, date: new Intl.DateTimeFormat(locale, RETIREMENT_DATE_FORMAT).format(retirementAt) };
}

export function modelRetirementNotice(retirement: ModelRetirement, t: Translate): string {
  const target = retirement.target.displayName ?? retirement.target.model;
  return retirement.date === undefined
    ? t('model.retiring', { target })
    : t('model.retiringOn', { target, date: retirement.date });
}
