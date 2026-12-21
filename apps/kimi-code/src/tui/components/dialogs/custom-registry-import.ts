import {
  Input,
  Key,
  matchesKey,
  truncateToWidth,
} from '@moonshot-ai/pi-tui';
import { Box, Input as DomInput, type TextBlock } from '@moonshot-ai/pi-tui/dom';

import { currentTheme } from '#/tui/theme';

import { blankRow, fadeUnlessFocused, showText, singleLine } from './dialog-elements';
import {
  bindHoverBackground,
  createFormCardShell,
  createPromptedControl,
  FormDialogContainer,
  isCancelKeyEvent,
  isCancelKeySequence,
  renderFramedCard,
  syncCardSubtitles,
  syncControlFocus,
  tokenThemeColor,
  type FormCardShell,
  type PromptedControl,
} from './form-elements';

export interface CustomRegistryImportValue {
  readonly url: string;
  readonly apiKey?: string;
}

export type CustomRegistryImportResult =
  | { readonly kind: 'ok'; readonly value: CustomRegistryImportValue }
  | { readonly kind: 'cancel' };

const TITLE = 'Import custom provider registry';
const SUBTITLE_DEFAULT = 'Paste an api.json URL; the Bearer token is optional.';
const SUBTITLE_URL_EMPTY = 'Registry URL cannot be empty.';
const FOOTER_NOT_LAST = 'Tab / ↑↓ to switch  ·  Enter for next field  ·  Esc to cancel';
const FOOTER_LAST = 'Tab / ↑↓ to switch  ·  Enter to submit  ·  Esc to cancel';
const URL_LABEL = 'Registry URL';
const TOKEN_LABEL = 'Bearer token (optional)';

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

interface RegistryFieldDom {
  readonly box: Box;
  readonly label: TextBlock;
  readonly prompted: PromptedControl<DomInput>;
  readonly syncHover: () => void;
}

interface RegistryDomElements {
  readonly root: Box;
  readonly shell: FormCardShell;
  readonly url: RegistryFieldDom;
  readonly token: RegistryFieldDom;
}

export class CustomRegistryImportDialogComponent extends FormDialogContainer<RegistryDomElements> {
  private readonly urlInput = new Input();
  private readonly tokenInput = new Input();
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
    if (defaultUrl.length > 0) this.urlInput.setValue(defaultUrl);
    this.urlInput.onSubmit = () => {
      this.focusField('token');
    };
    this.tokenInput.onSubmit = () => {
      this.handleSubmit();
    };
  }

  private handleNavKey(sequence: string): boolean {
    if (matchesKey(sequence, Key.tab) || matchesKey(sequence, Key.shift('tab'))) {
      this.toggleField();
      return true;
    }
    if (matchesKey(sequence, Key.down)) {
      this.focusField('token');
      return true;
    }
    if (matchesKey(sequence, Key.up)) {
      this.focusField('url');
      return true;
    }
    return false;
  }

  handleInput(data: string): void {
    if (this.done) return;
    if (isCancelKeySequence(data)) {
      this.cancel();
      this.syncDom(false);
      return;
    }
    if (this.handleNavKey(data)) {
      this.syncDom(true);
      return;
    }

    this.hint = 'none';
    if (this.activeField === 'url') {
      this.urlInput.handleInput(data);
    } else {
      this.tokenInput.handleInput(data);
    }
    if (this.dom !== undefined) {
      if (this.dom.url.prompted.control.value !== this.urlInput.getValue()) {
        this.dom.url.prompted.control.value = this.urlInput.getValue();
      }
      if (this.dom.token.prompted.control.value !== this.tokenInput.getValue()) {
        this.dom.token.prompted.control.value = this.tokenInput.getValue();
      }
    }
    this.syncDom(true);
  }

  override invalidate(): void {
    super.invalidate();
    this.urlInput.invalidate();
    this.tokenInput.invalidate();
    this.syncDom(false);
  }

  protected override createDom(): RegistryDomElements {
    const urlField = this.buildFieldDom('url', URL_LABEL, 'text', this.urlInput.getValue());
    const tokenField = this.buildFieldDom(
      'token',
      TOKEN_LABEL,
      'password',
      this.tokenInput.getValue(),
    );
    const shell = createFormCardShell(TITLE, [urlField.box, blankRow(), tokenField.box]);

    shell.root.addEventListener('keydown', (event) => {
      if (this.done) return;
      if (isCancelKeyEvent(event)) {
        event.preventDefault();
        this.cancel();
        this.syncDom(false);
        return;
      }
      if (this.handleNavKey(event.sequence)) {
        event.preventDefault();
        this.syncDom(true);
        return;
      }
      if (matchesKey(event.sequence, Key.enter)) {
        event.preventDefault();
        if (this.activeField === 'url') {
          this.focusField('token');
        } else {
          this.handleSubmit();
        }
        this.syncDom(true);
      }
    });

    return { root: shell.root, shell, url: urlField, token: tokenField };
  }

  private buildFieldDom(
    id: FieldId,
    labelText: string,
    type: 'text' | 'password',
    initialValue: string,
  ): RegistryFieldDom {
    const control = new DomInput();
    control.type = type;
    if (initialValue.length > 0) control.value = initialValue;
    const label = singleLine(labelText, { userSelect: 'none' });
    const prompted = createPromptedControl(control, () => {
      this.focusField(id);
      this.syncDom(true);
    });
    const box = new Box();
    box.append(label, prompted.row);
    const syncHover = bindHoverBackground(
      label,
      () => this.isFocused && !this.done && this.activeField !== id,
    );
    label.addEventListener('pointerdown', (event) => {
      if (event.button !== 'left' || this.done) return;
      this.focusField(id);
      this.syncDom(true);
    });
    control.addEventListener('focus', () => {
      if (this.done) return;
      if (this.activeField !== id) {
        this.activeField = id;
        this.hint = 'none';
      }
      this.syncDom(false);
    });
    control.addEventListener('input', () => {
      this.hint = 'none';
      if (id === 'url') this.urlInput.setValue(control.value);
      else this.tokenInput.setValue(control.value);
      this.syncDom(false);
    });
    return { box, label, prompted, syncHover };
  }

  protected override syncDom(moveFocus: boolean): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const dialogActive = this.isFocused && !this.done;
    fadeUnlessFocused(dom.root, dialogActive);
    syncCardSubtitles(
      dom.shell,
      [this.hint === 'url-empty' ? SUBTITLE_URL_EMPTY : SUBTITLE_DEFAULT],
      this.hint === 'url-empty' ? 'warning' : 'textDim',
    );
    showText(dom.shell.footer, this.activeField === 'url' ? FOOTER_NOT_LAST : FOOTER_LAST);

    const styleField = (entry: RegistryFieldDom, active: boolean): void => {
      Object.assign(entry.label.style, {
        color: tokenThemeColor(active ? 'accent' : 'textDim'),
        bold: active,
      });
      Object.assign(entry.prompted.prompt.style, {
        color: tokenThemeColor(active ? 'accent' : 'textDim'),
        bold: active,
      });
      entry.syncHover();
    };
    styleField(dom.url, this.activeField === 'url');
    styleField(dom.token, this.activeField === 'token');

    syncControlFocus(
      [
        { element: dom.url.prompted.control, active: !this.done && this.activeField === 'url' },
        { element: dom.token.prompted.control, active: !this.done && this.activeField === 'token' },
      ],
      moveFocus && dialogActive,
    );
  }

  override render(width: number): string[] {
    const dialogActive = this.isFocused && !this.done;
    this.urlInput.focused = dialogActive && this.activeField === 'url';
    this.tokenInput.focused = dialogActive && this.activeField === 'token';

    return renderFramedCard(width, (innerWidth) => {
      const subtitleText = this.hint === 'url-empty' ? SUBTITLE_URL_EMPTY : SUBTITLE_DEFAULT;
      const urlLabelStyled =
        this.activeField === 'url'
          ? currentTheme.boldFg('accent', URL_LABEL)
          : currentTheme.fg('textDim', URL_LABEL);
      const tokenLabelStyled =
        this.activeField === 'token'
          ? currentTheme.boldFg('accent', TOKEN_LABEL)
          : currentTheme.fg('textDim', TOKEN_LABEL);
      const urlInputLine = this.urlInput.render(innerWidth)[0] ?? '> ';
      const rawTokenInputLine = this.tokenInput.render(innerWidth)[0] ?? '> ';
      return [
        truncateToWidth(currentTheme.boldFg('textStrong', TITLE), innerWidth, '…'),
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
          currentTheme.fg('textDim', this.activeField === 'url' ? FOOTER_NOT_LAST : FOOTER_LAST),
          innerWidth,
          '…',
        ),
      ];
    });
  }

  private toggleField(): void {
    this.focusField(this.activeField === 'url' ? 'token' : 'url');
  }

  private focusField(field: FieldId): void {
    this.hint = 'none';
    this.activeField = field;
  }

  private handleSubmit(): void {
    if (this.done) return;

    const urlSource =
      this.dom?.root.isConnected === true
        ? this.dom.url.prompted.control.value
        : this.urlInput.getValue();
    const tokenSource =
      this.dom?.root.isConnected === true
        ? this.dom.token.prompted.control.value
        : this.tokenInput.getValue();
    const urlValue = urlSource.trim();
    const tokenValue = tokenSource.trim();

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
    if (this.done) return;
    this.done = true;
    this.onDone({ kind: 'cancel' });
  }
}
