import { Key, matchesKey, truncateToWidth } from '@moonshot-ai/pi-tui';
import { Box, Input as DomInput } from '@moonshot-ai/pi-tui/dom';

import { t, type LocalizedText } from '#/tui/i18n';
import { currentTheme } from '#/tui/theme';

import {
  bindPanelKeys,
  FieldLabel,
  FormCard,
  FormDialogContainer,
  isCancelKey,
  promptedRow,
  renderFramedCard,
  syncControlFocus,
} from './form-elements';
import { legacyInput, TextField } from './text-field';

export interface CustomRegistryImportValue {
  readonly url: string;
  readonly apiKey?: string;
}

export type CustomRegistryImportResult =
  | { readonly kind: 'ok'; readonly value: CustomRegistryImportValue }
  | { readonly kind: 'cancel' };

const TITLE: LocalizedText = {
  en: 'Import custom provider registry',
  zh: '从 api.json 源导入供应商',
};
const SUBTITLE_DEFAULT: LocalizedText = {
  en: 'Paste an api.json URL; the Bearer token is optional.',
  zh: '粘贴 api.json 源的 URL，Bearer token 选填。',
};
const SUBTITLE_URL_EMPTY: LocalizedText = {
  en: 'Registry URL cannot be empty.',
  zh: 'api.json 源 URL 不能为空。',
};
const FOOTER_NOT_LAST: LocalizedText = {
  en: 'Tab / ↑↓ to switch  ·  Enter for next field  ·  Esc to cancel',
  zh: 'Tab / ↑↓ 切换  ·  Enter 下一项  ·  Esc 取消',
};
const FOOTER_LAST: LocalizedText = {
  en: 'Tab / ↑↓ to switch  ·  Enter to submit  ·  Esc to cancel',
  zh: 'Tab / ↑↓ 切换  ·  Enter 提交  ·  Esc 取消',
};
const URL_LABEL: LocalizedText = { en: 'Registry URL', zh: 'api.json 源 URL' };
const TOKEN_LABEL: LocalizedText = { en: 'Bearer token (optional)', zh: 'Bearer token（选填）' };

type FieldId = 'url' | 'token';

function maskInputLine(raw: string): string {
  const prefix = '> ';
  if (!raw.startsWith(prefix)) return raw;

  let end = raw.length;
  while (end > prefix.length && raw[end - 1] === ' ') {
    end--;
  }
  const padding = raw.slice(end);
  const content = raw.slice(prefix.length, end);

  const parts = content.split(/(\u001B(?:\[[0-9;]*m|_pi:c\u0007))/);
  const maskedContent = parts
    .map((part, index) => {
      if (index % 2 === 1) return part;
      return part.replaceAll(/[^ ]/g, '•');
    })
    .join('');

  return prefix + maskedContent + padding;
}

interface RegistryFieldOptions {
  label?: string;
  control?: DomInput;
}

class RegistryField extends Box {
  readonly #label = new FieldLabel();
  #control: DomInput | undefined;

  constructor(options: RegistryFieldOptions = {}) {
    super();
    this.append(this.#label);
    this.label = options.label ?? '';
    this.control = options.control;
  }

  get label(): string {
    return this.#label.text;
  }

  set label(value: string) {
    this.#label.text = value;
  }

  get control(): DomInput | undefined {
    return this.#control;
  }

  set control(value: DomInput | undefined) {
    this.#control = value;
    this.replaceChildren(this.#label, ...(value === undefined ? [] : [promptedRow(value)]));
  }

  show(active: boolean, hoverable: boolean): void {
    this.#label.active = active;
    this.#label.hoverable = hoverable && !active;
  }
}

interface RegistryDomElements {
  readonly root: FormCard;
  readonly url: RegistryField;
  readonly token: RegistryField;
}

export class CustomRegistryImportDialogComponent extends FormDialogContainer<RegistryDomElements> {
  private readonly url: TextField<DomInput>;
  private readonly token: TextField<DomInput>;
  private readonly onDone: (result: CustomRegistryImportResult) => void;
  private activeField: FieldId = 'url';
  private done = false;
  private hint: 'none' | 'url-empty' = 'none';

  constructor(
    onDone: (result: CustomRegistryImportResult) => void,
    defaultUrl: string = '',
  ) {
    super();
    this.onDone = onDone;
    this.url = this.createField('url', 'text', defaultUrl);
    this.token = this.createField('token', 'password');
  }

  private createField(id: FieldId, type: 'text' | 'password', text?: string): TextField<DomInput> {
    return new TextField(
      {
        element: () => this.createControl(id, type),
        legacy: () => legacyInput(() => this.confirmField()),
      },
      text,
    );
  }

  private createControl(id: FieldId, type: 'text' | 'password'): DomInput {
    const control = new DomInput();
    control.type = type;
    control.addEventListener('focus', () => {
      if (this.activeField !== id) this.focusField(id);
      this.syncDom(false);
    });
    control.addEventListener('input', () => {
      this.hint = 'none';
      this.syncDom(false);
    });
    return control;
  }

  handleInput(data: string): void {
    if (this.done || this.handleKey(data)) return;
    this.hint = 'none';
    this[this.activeField].legacy().handleInput(data);
  }

  private handleKey(data: string): boolean {
    if (isCancelKey(data)) this.cancel();
    else if (matchesKey(data, Key.tab) || matchesKey(data, Key.shift('tab'))) {
      this.focusField(this.activeField === 'url' ? 'token' : 'url');
    } else if (matchesKey(data, Key.down)) this.focusField('token');
    else if (matchesKey(data, Key.up)) this.focusField('url');
    else return false;
    return true;
  }

  private confirmField(): void {
    if (this.activeField === 'url') this.focusField('token');
    else this.submit();
  }

  override invalidate(): void {
    super.invalidate();
    this.syncDom(false);
  }

  protected override createDom(): RegistryDomElements {
    const url = this.createFieldBox('url', t(URL_LABEL));
    const token = this.createFieldBox('token', t(TOKEN_LABEL));
    const gap = new Box();
    gap.style.height = 1;
    const root = new FormCard({ title: t(TITLE), fields: [url, gap, token] });
    bindPanelKeys(root, (data) => {
      if (this.done) return false;
      if (matchesKey(data, Key.enter)) this.confirmField();
      else if (!this.handleKey(data)) return false;
      this.syncDom(true);
      return true;
    });
    return { root, url, token };
  }

  private createFieldBox(id: FieldId, label: string): RegistryField {
    const field = new RegistryField({ label, control: this[id].element() });
    field.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left') return;
      this.focusField(id);
      this.syncDom(true);
    });
    return field;
  }

  protected override syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;
    dom.root.subtitles = [t(this.hint === 'url-empty' ? SUBTITLE_URL_EMPTY : SUBTITLE_DEFAULT)];
    dom.root.hint = t(this.activeField === 'url' ? FOOTER_NOT_LAST : FOOTER_LAST);
    const hoverable = this.isFocused && !this.done;
    dom.url.show(this.activeField === 'url', hoverable);
    dom.token.show(this.activeField === 'token', hoverable);

    syncControlFocus(
      [
        { element: this.url.element(), active: !this.done && this.activeField === 'url' },
        { element: this.token.element(), active: !this.done && this.activeField === 'token' },
      ],
      this.done || (moveFocus && this.isFocused),
    );
  }

  override render(width: number): string[] {
    const dialogActive = this.isFocused && !this.done;
    const urlInput = this.url.legacy();
    const tokenInput = this.token.legacy();
    urlInput.focused = dialogActive && this.activeField === 'url';
    tokenInput.focused = dialogActive && this.activeField === 'token';

    return renderFramedCard(width, (innerWidth) => {
      const subtitleText = t(this.hint === 'url-empty' ? SUBTITLE_URL_EMPTY : SUBTITLE_DEFAULT);
      const urlLabelStyled =
        this.activeField === 'url'
          ? currentTheme.boldFg('accent', t(URL_LABEL))
          : currentTheme.fg('textDim', t(URL_LABEL));
      const tokenLabelStyled =
        this.activeField === 'token'
          ? currentTheme.boldFg('accent', t(TOKEN_LABEL))
          : currentTheme.fg('textDim', t(TOKEN_LABEL));
      const urlInputLine = urlInput.render(innerWidth)[0] ?? '> ';
      const rawTokenInputLine = tokenInput.render(innerWidth)[0] ?? '> ';
      return [
        truncateToWidth(currentTheme.boldFg('textStrong', t(TITLE)), innerWidth, '…'),
        '',
        truncateToWidth(currentTheme.fg('textDim', subtitleText), innerWidth, '…'),
        '',
        truncateToWidth(urlLabelStyled, innerWidth, '…'),
        urlInputLine,
        '',
        truncateToWidth(tokenLabelStyled, innerWidth, '…'),
        maskInputLine(rawTokenInputLine),
        '',
        truncateToWidth(
          currentTheme.fg('textDim', t(this.activeField === 'url' ? FOOTER_NOT_LAST : FOOTER_LAST)),
          innerWidth,
          '…',
        ),
      ];
    });
  }

  private focusField(field: FieldId): void {
    this.hint = 'none';
    this.activeField = field;
  }

  private submit(): void {
    const urlValue = this.url.value.trim();
    const tokenValue = this.token.value.trim();

    if (urlValue.length === 0) {
      this.hint = 'url-empty';
      this.activeField = 'url';
      return;
    }

    this.done = true;
    this.onDone({
      kind: 'ok',
      value: { url: urlValue, apiKey: tokenValue.length > 0 ? tokenValue : undefined },
    });
  }

  private cancel(): void {
    this.done = true;
    this.onDone({ kind: 'cancel' });
  }
}
