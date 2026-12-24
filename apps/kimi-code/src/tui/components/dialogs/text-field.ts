import { Input, type Component, type Focusable } from '@moonshot-ai/pi-tui';
import { TextArea, type Input as DomInput } from '@moonshot-ai/pi-tui/dom';

export interface LegacyTextInput extends Component, Focusable {
  getValue(): string;
  setValue(value: string): void;
  setCursor?(position: number): void;
  handleInput(data: string): void;
}

type FieldState<TElement, TLegacy> =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'legacy'; readonly input: TLegacy }
  | { readonly kind: 'element'; readonly control: TElement };

export interface TextFieldControls<TElement, TLegacy> {
  readonly element: () => TElement;
  readonly legacy: () => TLegacy;
}

export class TextField<
  TElement extends DomInput | TextArea,
  TLegacy extends LegacyTextInput = Input,
> {
  private state: FieldState<TElement, TLegacy>;

  constructor(
    private readonly controls: TextFieldControls<TElement, TLegacy>,
    text = '',
  ) {
    this.state = { kind: 'text', text };
  }

  get value(): string {
    const { state } = this;
    switch (state.kind) {
      case 'text':
        return state.text;
      case 'legacy':
        return state.input.getValue();
      case 'element':
        return state.control instanceof TextArea
          ? state.control.getExpandedValue()
          : state.control.value;
    }
  }

  set value(text: string) {
    const { state } = this;
    switch (state.kind) {
      case 'text':
        this.state = { kind: 'text', text };
        return;
      case 'legacy':
        state.input.setValue(text);
        state.input.setCursor?.(text.length);
        return;
      case 'element':
        state.control.value = text;
    }
  }

  element(): TElement {
    if (this.state.kind === 'element') return this.state.control;
    const control = this.controls.element();
    control.value = this.value;
    this.state = { kind: 'element', control };
    return control;
  }

  legacy(): TLegacy {
    if (this.state.kind === 'legacy') return this.state.input;
    const input = this.controls.legacy();
    input.setValue(this.value);
    if (this.state.kind === 'text') this.state = { kind: 'legacy', input };
    return input;
  }
}

export function legacyInput(
  onSubmit: () => void,
  options?: ConstructorParameters<typeof Input>[0],
): Input {
  const input = new Input(options);
  input.onSubmit = onSubmit;
  return input;
}
