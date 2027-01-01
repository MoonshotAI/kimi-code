import type { LocalizedSurveyCopy } from '@moonshot-ai/kimi-code-product/session-rating';
import { parseColor, type Component } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  renderElementToAnsiLines,
  TextBlock,
  themeColor,
  type DomComponent,
  type Span,
  type StyleColor,
} from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '../../i18n';
import { currentTheme } from '../../theme';
import { singleLine, span } from '../dialogs/dialog-elements';
import { ElementButtons } from '../dialogs/element-button';

export type NpsPanelPhase = 'open' | 'thanks';

export interface NpsPanelView {
  phase: NpsPanelPhase;
  fullUrl: string;
  linkText: LocalizedSurveyCopy;
  subText: LocalizedSurveyCopy;
}

export interface NpsPanelActions {
  openLink(): void;
  dismiss(): void;
}

interface NpsColorSet {
  readonly dot: StyleColor;
  readonly link: StyleColor;
  readonly sub: StyleColor;
  readonly esc: StyleColor;
  readonly thanks: StyleColor;
}

interface NpsElements {
  readonly root: Box;
  readonly openRow: Box;
  readonly linkSpan: Span;
  readonly subSpan: Span;
  readonly escSpan: Span;
  readonly thanksRow: Box;
  readonly thanksLabel: Span;
}

const DOT = '●';
const SEGMENT_GAP = '  ';
const DISMISS_TAG = '[esc]';
const THANKS: LocalizedText = { en: 'Thanks for your feedback!', zh: '感谢你的反馈！' };

const LIVE_COLORS: NpsColorSet = {
  dot: themeColor('success'),
  link: themeColor('primary'),
  sub: themeColor('textDim'),
  esc: themeColor('textMuted'),
  thanks: themeColor('success'),
};

function resolvedPaletteColors(): NpsColorSet {
  const { palette } = currentTheme;
  return {
    dot: parseColor(palette.success),
    link: parseColor(palette.primary),
    sub: parseColor(palette.textDim),
    esc: parseColor(palette.textMuted),
    thanks: parseColor(palette.success),
  };
}

function createNpsElements(
  colors: NpsColorSet,
  buttons?: ElementButtons,
  actions?: NpsPanelActions,
): NpsElements {
  const createDot = (): TextBlock => {
    const block = singleLine('', { flexShrink: 0 });
    block.append(span(DOT, { color: colors.dot }), ' ');
    return block;
  };

  const linkSpan = span('', { color: colors.link, underline: true, cursor: 'pointer' });
  const subSpan = span('', { color: colors.sub });
  const escSpan = span(DISMISS_TAG, { color: colors.esc, cursor: 'pointer' });

  const body = new TextBlock('');
  Object.assign(body.style, { flexGrow: 1, flexShrink: 1 });
  body.append(linkSpan, SEGMENT_GAP, subSpan, SEGMENT_GAP, escSpan);

  const openRow = new Box();
  openRow.style.flexDirection = 'row';
  openRow.append(createDot(), body);

  const thanksText = createDot();
  const thanksLabel = span('', { color: colors.thanks });
  thanksText.append(thanksLabel);
  const thanksRow = new Box();
  thanksRow.style.flexDirection = 'row';
  thanksRow.append(thanksText);

  if (buttons !== undefined) {
    buttons.set('link', linkSpan, () => actions?.openLink());
    buttons.set('dismiss', escSpan, () => actions?.dismiss());
  }

  const root = new Box();
  root.append(openRow, thanksRow);
  return {
    root,
    openRow,
    linkSpan,
    subSpan,
    escSpan,
    thanksRow,
    thanksLabel,
  };
}

function syncNpsElements(
  elements: NpsElements,
  view: NpsPanelView,
  buttons?: ElementButtons,
): void {
  const isOpen = view.phase === 'open';
  elements.openRow.hidden = !isOpen;
  elements.thanksRow.hidden = isOpen;

  const linkLabel = t(view.linkText);
  const subLabel = t(view.subText);
  if (elements.linkSpan.textContent !== linkLabel) elements.linkSpan.textContent = linkLabel;
  elements.linkSpan.href = isOpen && view.fullUrl.length > 0 ? view.fullUrl : undefined;
  if (elements.subSpan.textContent !== subLabel) elements.subSpan.textContent = subLabel;

  const thanksText = t(THANKS);
  if (elements.thanksLabel.textContent !== thanksText) elements.thanksLabel.textContent = thanksText;

  if (buttons !== undefined) {
    const linkBtn = buttons.get('link');
    if (linkBtn !== undefined) linkBtn.disabled = !isOpen;
    const dismissBtn = buttons.get('dismiss');
    if (dismissBtn !== undefined) dismissBtn.disabled = !isOpen;
  }
}

export class NpsPanelComponent implements Component, DomComponent {
  private readonly buttons = new ElementButtons();
  private elements: NpsElements | undefined;
  private synced: readonly unknown[] = [];

  constructor(
    private readonly view: NpsPanelView,
    private readonly actions?: NpsPanelActions,
  ) {}

  invalidate(): void {
    this.synced = [];
  }

  [DOM_ELEMENT](): Box {
    return this.ensureElements().root;
  }

  consumeLayoutChange(): boolean {
    const elements = this.elements;
    if (elements?.root.isConnected !== true) return false;
    const inputs = [
      elements.root.getBoundingClientRect().width,
      this.view.phase,
      this.view.fullUrl,
      t(this.view.linkText),
      t(this.view.subText),
      t(THANKS),
    ];
    if (inputs.every((input, index) => input === this.synced[index])) return false;
    this.synced = inputs;
    syncNpsElements(elements, this.view, this.buttons);
    return true;
  }

  render(width: number): string[] {
    if (width < 1) return [''];
    const detached = createNpsElements(resolvedPaletteColors());
    syncNpsElements(detached, this.view);
    const lines = renderElementToAnsiLines(detached.root, width);
    return lines.length > 0 ? lines : [''];
  }

  private ensureElements(): NpsElements {
    if (this.elements !== undefined) return this.elements;
    this.elements = createNpsElements(LIVE_COLORS, this.buttons, this.actions);
    syncNpsElements(this.elements, this.view, this.buttons);
    return this.elements;
  }
}
