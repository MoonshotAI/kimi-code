import { Box, DOM_ELEMENT, type DomComponent } from '@moonshot-ai/pi-tui/dom';

export class BlankLineComponent extends Box implements DomComponent {
  constructor() {
    super();
    this.style.height = 1;
  }

  invalidate(): void {}

  render(_width: number): string[] {
    return [''];
  }

  [DOM_ELEMENT](): Box {
    return this;
  }
}
