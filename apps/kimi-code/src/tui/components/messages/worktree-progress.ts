import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  type DomComponent,
  type Element,
  Span,
  TextBlock,
  themeColor,
} from '@moonshot-ai/pi-tui/dom';

import { WORKTREE_LISTED_FILES, WORKTREE_SHORT_SHA_LENGTH } from '#/constant/worktree';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { FAILURE_MARK, STATUS_BULLET, SUCCESS_MARK } from '#/tui/constant/symbols';
import { WORKTREE_ERROR_OUTPUT_LINES } from '#/tui/constant/worktree';
import { t } from '#/tui/i18n';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { SpinnerTicker } from '#/tui/utils/spinner-ticker';
import { abbreviateHome } from '#/utils/paths';

export type WorktreeStepStatus = 'running' | 'done' | 'failed';

export type WorktreeProgressRow =
  | { readonly step: 'check'; readonly status: WorktreeStepStatus; readonly sourceDir: string; readonly output?: readonly string[] }
  | {
      readonly step: 'add';
      readonly status: WorktreeStepStatus;
      readonly path: string;
      readonly head: string;
      readonly output?: readonly string[];
    }
  | {
      readonly step: 'include';
      readonly status: WorktreeStepStatus;
      readonly copiedFiles: readonly string[];
      readonly output?: readonly string[];
    };

export type WorktreeProgress =
  | { readonly phase: 'creating' | 'stopped'; readonly name?: string; readonly rows: readonly WorktreeProgressRow[] }
  | {
      readonly phase: 'entered' | 'moved';
      readonly name: string;
      readonly sourceDir: string;
      readonly sourceDirty: boolean;
      readonly missingSubdir?: string;
    }
  | {
      readonly phase: 'move_failed';
      readonly name: string;
      readonly sourceDir: string;
      readonly reason: string;
    }
  | { readonly phase: 'cancelled'; readonly sourceDir: string };

interface Tinted {
  readonly text: string;
  readonly token: ColorToken;
}

interface StepView {
  readonly mark: Tinted;
  readonly label: string;
  readonly detail: string | undefined;
  readonly output: readonly string[];
}

interface ProgressView {
  readonly mark: Tinted;
  readonly title: Tinted;
  readonly notes: readonly Tinted[];
  readonly steps: readonly StepView[];
}

const INCLUDE_FILE = '.worktreeinclude';

export class WorktreeProgressComponent extends Box implements DomComponent {
  private progress: WorktreeProgress = { phase: 'creating', rows: [] };
  private readonly spinner: SpinnerTicker;
  private readonly mark = markBlock();
  private readonly title = new TextBlock();
  private readonly notes = new Box();
  private readonly steps = new Box();

  constructor(onTick: () => void) {
    super();
    this.spinner = new SpinnerTicker(() => {
      this.sync();
      onTick();
    });
    const body = new Box();
    Object.assign(body.style, { flexGrow: 1, flexBasis: 0 });
    body.append(this.title, this.notes, this.steps);
    Object.assign(this.style, { flexDirection: 'row', paddingTop: 1 });
    this.append(this.mark, body);
    this.sync();
  }

  update(progress: WorktreeProgress): void {
    this.progress = progress;
    if (progress.phase === 'creating' && progress.rows.some((row) => row.status === 'running')) this.spinner.start();
    else this.spinner.stop();
    this.sync();
  }

  invalidate(): void {
    this.sync();
  }

  dispose(): void {
    this.spinner.dispose();
  }

  override connectedCallback(): void {
    if (this.progress.phase === 'creating' && this.progress.rows.some((row) => row.status === 'running')) {
      this.spinner.start();
    }
  }

  override disconnectedCallback(): void {
    this.spinner.stop();
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth === 0) return [''];
    const view = this.view();
    const lines = [
      '',
      ...wrapped(tint(view.mark), tint(view.title), safeWidth),
      ...view.notes.flatMap((note) => wrapped(MESSAGE_INDENT, tint(note), safeWidth)),
      ...view.steps.flatMap((step) => renderStep(step, safeWidth)),
    ];
    return lines.map((line) => truncateToWidth(line, safeWidth, '…'));
  }

  [DOM_ELEMENT](): Box {
    return this;
  }

  private view(): ProgressView {
    return progressView(this.progress, this.spinner.current);
  }

  private sync(): void {
    const view = this.view();
    showTinted(this.mark, view.mark);
    showTinted(this.title, view.title);
    syncChildren(this.notes, view.notes, () => new TextBlock(), showTinted);
    syncChildren(this.steps, view.steps, () => new StepRow(), (row, step) => {
      row.update(step);
    });
  }
}

class StepRow extends Box {
  private readonly mark = markBlock();
  private readonly label = new Span();
  private readonly detail = new Span();
  private readonly output = new Box();

  constructor() {
    super();
    this.detail.style.color = themeColor('textDim');
    const text = new TextBlock();
    text.style.color = themeColor('text');
    text.append(this.label, this.detail);
    const body = new Box();
    Object.assign(body.style, { flexGrow: 1, flexBasis: 0 });
    body.append(text, this.output);
    this.style.flexDirection = 'row';
    this.append(this.mark, body);
  }

  update(step: StepView): void {
    showTinted(this.mark, step.mark);
    this.label.textContent = step.label;
    this.detail.textContent = step.detail === undefined ? '' : `  ${step.detail}`;
    syncChildren(this.output, step.output, outputLine, (block, line) => {
      block.textContent = line;
    });
  }
}

function progressView(progress: WorktreeProgress, spinner: string): ProgressView {
  switch (progress.phase) {
    case 'entered':
    case 'moved':
      return {
        mark: { text: SUCCESS_MARK, token: 'success' },
        title: {
          text:
            progress.phase === 'moved'
              ? t({
                  en: `Moved session to worktree ${progress.name}`,
                  zh: `已将会话移到工作树 ${progress.name}`,
                })
              : t({ en: `Entered worktree ${progress.name}`, zh: `已进入工作树 ${progress.name}` }),
          token: 'text',
        },
        notes: arrivalNotes(progress).map((note) => ({ text: note, token: 'warning' })),
        steps: [],
      };
    case 'move_failed':
      return {
        mark: { text: FAILURE_MARK, token: 'error' },
        title: {
          text: t({
            en: `Created worktree ${progress.name}, couldn't move session`,
            zh: `已创建工作树 ${progress.name}，但无法移动会话`,
          }),
          token: 'text',
        },
        notes: [
          { text: progress.reason, token: 'error' },
          {
            text: t({
              en: `Session stays in ${abbreviateHome(progress.sourceDir)}. Run /worktree to open ${progress.name}.`,
              zh: `会话仍在 ${abbreviateHome(progress.sourceDir)}。运行 /worktree 可以打开 ${progress.name}。`,
            }),
            token: 'textMuted',
          },
        ],
        steps: [],
      };
    case 'cancelled':
      return {
        mark: { text: STATUS_BULLET, token: 'textDim' },
        title: {
          text: t({
            en: `Cancelled. Staying in ${abbreviateHome(progress.sourceDir)}.`,
            zh: `已取消，仍在 ${abbreviateHome(progress.sourceDir)}。`,
          }),
          token: 'textDim',
        },
        notes: [],
        steps: [],
      };
    case 'creating':
    case 'stopped':
      return {
        mark: { text: STATUS_BULLET, token: progress.phase === 'creating' ? 'primary' : 'textDim' },
        title: {
          text:
            progress.name === undefined
              ? t({ en: 'Creating worktree', zh: '创建工作树' })
              : t({ en: `Creating worktree ${progress.name}`, zh: `创建工作树 ${progress.name}` }),
          token: 'text',
        },
        notes: [],
        steps: progress.rows
          .filter((row) => !(row.step === 'include' && row.status === 'done' && row.copiedFiles.length === 0))
          .map((row) => stepView(row, spinner)),
      };
  }
}

function stepView(row: WorktreeProgressRow, spinner: string): StepView {
  const mark: Tinted =
    row.status === 'running'
      ? { text: `${spinner} `, token: 'primary' }
      : row.status === 'done'
        ? { text: SUCCESS_MARK, token: 'success' }
        : { text: FAILURE_MARK, token: 'error' };
  const output = row.status === 'failed' ? (row.output ?? []).slice(-WORKTREE_ERROR_OUTPUT_LINES) : [];
  return { mark, ...stepLabel(row), output };
}

function stepLabel(row: WorktreeProgressRow): { readonly label: string; readonly detail: string | undefined } {
  switch (row.step) {
    case 'check': {
      const sourceDir = abbreviateHome(row.sourceDir);
      const label =
        row.status === 'running'
          ? t({ en: `Checking ${sourceDir}`, zh: `正在检查 ${sourceDir}` })
          : row.status === 'done'
            ? t({ en: `Checked ${sourceDir}`, zh: `已检查 ${sourceDir}` })
            : t({ en: `Couldn't check ${sourceDir}`, zh: `无法检查 ${sourceDir}` });
      return { label, detail: undefined };
    }
    case 'add': {
      const path = abbreviateHome(row.path);
      if (row.status === 'running') {
        return { label: t({ en: `Creating ${path}`, zh: `正在创建 ${path}` }), detail: undefined };
      }
      if (row.status === 'failed') {
        return {
          label: t({ en: `Couldn't create ${path}`, zh: `无法创建 ${path}` }),
          detail: undefined,
        };
      }
      return {
        label: t({ en: `Created ${path}`, zh: `已创建 ${path}` }),
        detail: t({
          en: `detached at ${row.head.slice(0, WORKTREE_SHORT_SHA_LENGTH)}`,
          zh: `分离头指针，位于 ${row.head.slice(0, WORKTREE_SHORT_SHA_LENGTH)}`,
        }),
      };
    }
    case 'include': {
      if (row.status === 'running') {
        return {
          label: t({
            en: `Copying files from ${INCLUDE_FILE}`,
            zh: `正在按 ${INCLUDE_FILE} 复制文件`,
          }),
          detail: undefined,
        };
      }
      if (row.status === 'failed') {
        return {
          label: t({
            en: `Couldn't copy files from ${INCLUDE_FILE}`,
            zh: `无法按 ${INCLUDE_FILE} 复制文件`,
          }),
          detail: undefined,
        };
      }
      const count = row.copiedFiles.length;
      const listed = row.copiedFiles.slice(0, WORKTREE_LISTED_FILES).join(', ');
      const more =
        count > WORKTREE_LISTED_FILES
          ? t({
              en: ` +${String(count - WORKTREE_LISTED_FILES)} more`,
              zh: `，还有 ${String(count - WORKTREE_LISTED_FILES)} 个`,
            })
          : '';
      return {
        label: t({
          en: `Copied ${String(count)} ${count === 1 ? 'file' : 'files'} from ${INCLUDE_FILE}`,
          zh: `已按 ${INCLUDE_FILE} 复制 ${String(count)} 个文件`,
        }),
        detail: `${listed}${more}`,
      };
    }
  }
}

function arrivalNotes(progress: Extract<WorktreeProgress, { phase: 'entered' | 'moved' }>): string[] {
  const notes: string[] = [];
  if (progress.sourceDirty) {
    notes.push(
      t({
        en: `Uncommitted changes in ${abbreviateHome(progress.sourceDir)} stay there.`,
        zh: `${abbreviateHome(progress.sourceDir)} 中未提交的修改会留在原处。`,
      }),
    );
  }
  if (progress.missingSubdir !== undefined) {
    notes.push(
      progress.phase === 'moved'
        ? t({
            en: `${progress.missingSubdir} doesn't exist at this commit, so the session continues at the worktree root.`,
            zh: `这个提交中没有 ${progress.missingSubdir}，会话从工作树根目录继续。`,
          })
        : t({
            en: `${progress.missingSubdir} doesn't exist at this commit, so the session starts at the worktree root.`,
            zh: `这个提交中没有 ${progress.missingSubdir}，会话从工作树根目录开始。`,
          }),
    );
  }
  return notes;
}

function renderStep(step: StepView, width: number): string[] {
  const label =
    currentTheme.fg('text', step.label) + (step.detail === undefined ? '' : currentTheme.fg('textDim', `  ${step.detail}`));
  return [
    ...wrapped(`${MESSAGE_INDENT}${tint(step.mark)}`, label, width),
    ...step.output.map((line) => truncateToWidth(currentTheme.fg('textMuted', `${MESSAGE_INDENT}  ${line}`), width, '…')),
  ];
}

function tint({ text, token }: Tinted): string {
  return currentTheme.fg(token, text);
}

function wrapped(prefix: string, text: string, width: number): string[] {
  const indent = ' '.repeat(visibleWidth(prefix));
  return wrapTextWithAnsi(text, Math.max(1, width - indent.length)).map((line, index) =>
    index === 0 ? `${prefix}${line}` : `${indent}${line}`,
  );
}

function markBlock(): TextBlock {
  const block = new TextBlock();
  block.style.textWrap = 'wrap';
  block.style.width = MESSAGE_INDENT.length;
  block.style.flexShrink = 0;
  block.style.userSelect = 'none';
  block.style.pointerEvents = 'none';
  return block;
}

function outputLine(): TextBlock {
  const block = new TextBlock();
  block.style.textWrap = 'nowrap';
  block.style.textOverflow = 'ellipsis';
  block.style.minHeight = 1;
  block.style.color = themeColor('textMuted');
  return block;
}

function showTinted(block: TextBlock, { text, token }: Tinted): void {
  block.textContent = text;
  block.style.color = themeColor(token);
}

function syncChildren<T, E extends Element>(
  box: Box,
  items: readonly T[],
  create: () => E,
  update: (element: E, item: T) => void,
): void {
  for (const [index, item] of items.entries()) {
    let element = box.children[index] as E | undefined;
    if (element === undefined) {
      element = create();
      box.append(element);
    }
    update(element, item);
  }
  for (const extra of box.children.slice(items.length)) extra.remove();
}
