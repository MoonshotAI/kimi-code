import { visibleWidth } from '@moonshot-ai/pi-tui';
import { Box, DOM_ELEMENT, type DomComponent, TextBlock, themeColor } from '@moonshot-ai/pi-tui/dom';

export const JUMP_TO_BOTTOM_LABEL = ' ↓ Jump to bottom ';

export class JumpToBottomButton extends Box implements DomComponent {
  constructor(jump: () => void) {
    super();
    const label = new TextBlock(JUMP_TO_BOTTOM_LABEL);
    Object.assign(label.style, { color: themeColor('primary'), textWrap: 'nowrap' });
    Object.assign(this.style, { position: 'absolute', bottom: 0, userSelect: 'none', cursor: 'pointer' });
    this.append(label);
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
    this.hidden = !shown;
    this.style.left = Math.max(0, Math.floor((width - visibleWidth(JUMP_TO_BOTTOM_LABEL)) / 2));
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  render(): string[] {
    return [];
  }

  invalidate(): void {}
}
