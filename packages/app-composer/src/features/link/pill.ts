import { truncateGraphemes } from '../../model/graphemes';
import { iconSvg } from '../../shared/icons';
import type { LinkAttrs } from './url';

export const LINK_LABEL_MAX = 32;

export function truncateLinkLabel(label: string): string {
  return truncateGraphemes(label, LINK_LABEL_MAX);
}

export function linkIconSvg(kind: LinkAttrs['kind']): string {
  return iconSvg(kind === 'github' ? 'github' : 'link', 'sm');
}

export function updateLinkPillElement(pill: HTMLElement, attrs: LinkAttrs): void {
  pill.dataset.linkHref = attrs.href;
  pill.dataset.linkLabel = attrs.label;
  pill.dataset.linkKind = attrs.kind;
  if (attrs.customLabel === true) pill.dataset.linkCustomLabel = 'true';
  else delete pill.dataset.linkCustomLabel;
  pill.setAttribute('aria-label', `${attrs.label} (${attrs.href})`);
  const icon = pill.querySelector('.mention-pill-icon');
  if (icon !== null) icon.innerHTML = linkIconSvg(attrs.kind);
  const name = pill.querySelector('.mention-pill-name');
  if (name !== null) name.textContent = truncateLinkLabel(attrs.label);
}

export function buildLinkPill(attrs: LinkAttrs): HTMLElement {
  const pill = document.createElement('span');
  pill.className = 'mention-pill link-pill';
  const icon = document.createElement('span');
  icon.className = 'mention-pill-icon';
  icon.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'mention-pill-name';
  pill.append(icon, label);
  updateLinkPillElement(pill, attrs);
  return pill;
}

export function linkAttrsFromElement(pill: HTMLElement): LinkAttrs | null {
  const href = pill.dataset.linkHref;
  const label = pill.dataset.linkLabel;
  const kind = pill.dataset.linkKind;
  if (!href || !label || (kind !== 'github' && kind !== 'web')) return null;
  return { href, label, kind, customLabel: pill.dataset.linkCustomLabel === 'true' ? true : undefined };
}
