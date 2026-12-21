import { getOsc8LinkAtColumn } from '@moonshot-ai/pi-tui';
import { AnsiComponentElement, type Element, type TuiPointerEvent } from '@moonshot-ai/pi-tui/dom';

interface Press {
  readonly x: number;
  readonly y: number;
  moved: boolean;
}

export class PlainClicks {
  private press: Press | undefined;

  constructor(private readonly selecting: () => boolean) {}

  watch(element: Element): void {
    element.addEventListener('pointerdown', ({ x, y }) => {
      this.press = { x, y, moved: false };
    }, { capture: true });
    element.addEventListener('pointermove', ({ x, y, buttons }) => {
      const press = this.press;
      if (press !== undefined && buttons !== 0 && (x !== press.x || y !== press.y)) press.moved = true;
    }, { capture: true });
    element.addEventListener('pointerleave', ({ x, y }) => {
      const press = this.press;
      if (press !== undefined && (x !== press.x || y !== press.y)) press.moved = true;
    });
  }

  accepts(event: TuiPointerEvent): boolean {
    const press = this.press;
    return press !== undefined &&
      !press.moved &&
      press.x === event.x &&
      press.y === event.y &&
      !this.selecting() &&
      linkAt(event) === undefined;
  }
}

function linkAt(event: TuiPointerEvent): string | undefined {
  const { target } = event;
  if (!(target instanceof AnsiComponentElement)) return undefined;
  const rect = target.getBoundingClientRect();
  const line = target.component.render(rect.width)[event.y - rect.y];
  return line === undefined ? undefined : getOsc8LinkAtColumn(line, event.x - rect.x);
}
