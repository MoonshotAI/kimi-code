import type { BrowserCaptureTarget } from '@moonshot-ai/app-core/browser-reference';
import { splitGraphemes } from '../../model/graphemes';

export type BrowserTargetNameKind = 'button' | 'input' | 'image' | 'link' | 'heading' | 'element' | 'region';

const MAX_CAPTURE_NAME_GRAPHEMES = 200;
const MAX_CAPTURE_NAME_UNITS = 200;
const MAX_GENERIC_TEXT_GRAPHEMES = 64;

function truncateCaptureName(text: string): string {
  const graphemes = splitGraphemes(text);
  const kept: string[] = [];
  let units = 0;
  for (const grapheme of graphemes) {
    if (kept.length >= MAX_CAPTURE_NAME_GRAPHEMES - 1 || units + grapheme.length > MAX_CAPTURE_NAME_UNITS - 1) break;
    kept.push(grapheme);
    units += grapheme.length;
  }
  return kept.length === graphemes.length ? text : `${kept.join('')}…`;
}

export function browserTargetName(target: BrowserCaptureTarget): { kind: BrowserTargetNameKind; name?: string } {
  if (target.kind === 'region') return { kind: 'region' };
  const tag = target.tagName.toLowerCase();
  const role = target.role?.toLowerCase();
  const kind: BrowserTargetNameKind = role === 'button' || tag === 'button'
    ? 'button'
    : role === 'img' || tag === 'img'
      ? 'image'
      : role === 'link' || tag === 'a'
        ? 'link'
        : role === 'heading' || /^h[1-6]$/.test(tag)
          ? 'heading'
          : ['textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'slider'].includes(role ?? '') || ['input', 'textarea', 'select'].includes(tag)
            ? 'input'
            : 'element';
  const accessibleName = target.accessibleName?.replace(/\s+/g, ' ').trim();
  if (accessibleName) return { kind, name: truncateCaptureName(accessibleName) };
  const visibleText = target.text?.trim();
  const maxTextGraphemes = kind === 'element' ? MAX_GENERIC_TEXT_GRAPHEMES : MAX_CAPTURE_NAME_GRAPHEMES;
  if (visibleText && (kind !== 'element' || ['span', 'p', 'label'].includes(tag)) && !/[\r\n]/.test(visibleText) && splitGraphemes(visibleText).length <= maxTextGraphemes) {
    return { kind, name: truncateCaptureName(visibleText.replace(/\s+/g, ' ')) };
  }
  return { kind };
}
