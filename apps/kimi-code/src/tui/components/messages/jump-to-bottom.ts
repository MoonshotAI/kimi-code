import { visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '#/tui/i18n';

export const JUMP_TO_BOTTOM_LABEL: LocalizedText = { en: ' ↓ Jump to bottom ', zh: ' ↓ 回到底部 ' };

export class JumpToBottomButton extends Box implements DomComponent {
  private readonly label = new TextBlock('');

  constructor(jump: () => void) {
    super();
    Object.assign(this.label.style, { color: themeColor('primary'), textWrap: 'nowrap' });
    Object.assign(this.style, { position: 'absolute', bottom: 0, userSelect: 'none', cursor: 'pointer' });
    this.append(this.label);
    this.hidden = true;
    this.addEventListener('pointerdown', (event) => {
      event.preventDefault();
    });
    this.addEventListener('click', (event) => {
      event.preventDefault();
      jump();
    });
  }

  place(width: number, shown: boolean): void {
    const label = t(JUMP_TO_BOTTOM_LABEL);
    this.label.textContent = label;
    this.hidden = !shown;
    this.style.left = Math.max(0, Math.floor((width - visibleWidth(label)) / 2));
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  render(): string[] {
    return [];
  }

  invalidate(): void {}
}
