import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';
import { type Element, spansFromAnsi, type TextBlock } from '@moonshot-ai/pi-tui/dom';

import { WORKTREE_LISTED_FILES, WORKTREE_SHORT_SHA_LENGTH } from '#/constant/worktree';
import { blankRow, indented } from '#/tui/components/dialogs/dialog-elements';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { FAILURE_MARK, STATUS_BULLET, SUCCESS_MARK } from '#/tui/constant/symbols';
import { WORKTREE_ERROR_OUTPUT_LINES } from '#/tui/constant/worktree';
import { currentTheme } from '#/tui/theme';
import { SpinnerTicker } from '#/tui/utils/spinner-ticker';
import { abbreviateHome } from '#/utils/paths';

import {
  hangingRow,
  markerBlock,
  textBlock,
  truncatedLine,
  WidthAwareMessageComponent,
} from './message-elements';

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

type ProgressLine =
  | { readonly kind: 'text'; readonly marker: string; readonly text: string; readonly running?: boolean }
  | { readonly kind: 'output'; readonly text: string };

const INCLUDE_FILE = '.worktreeinclude';
const OUTPUT_INDENT = `${MESSAGE_INDENT}  `;

export class WorktreeProgressComponent extends WidthAwareMessageComponent {
  private progress: WorktreeProgress = { phase: 'creating', rows: [] };
  private readonly spinner: SpinnerTicker;
  private spinnerBlocks: TextBlock[] = [];

  constructor(onTick: () => void) {
    super({ paddingTop: 1 });
    this.spinner = new SpinnerTicker(() => {
      for (const block of this.spinnerBlocks) block.replaceChildren(...spansFromAnsi(this.runningMarker()));
      onTick();
    });
  }

  update(progress: WorktreeProgress): void {
    this.progress = progress;
    if (progress.phase === 'creating' && progress.rows.some((row) => row.status === 'running')) this.spinner.start();
    else this.spinner.stop();
    this.element.rebuild();
  }

  dispose(): void {
    this.spinner.dispose();
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth === 0) return [''];
    const lines = this.progressLines().flatMap((line) =>
      line.kind === 'output'
        ? [currentTheme.fg('textMuted', OUTPUT_INDENT + line.text)]
        : wrapped(line.marker, line.text, safeWidth),
    );
    return ['', ...lines].map((line) => truncateToWidth(line, safeWidth, '…'));
  }

  protected buildElements(width: number): Element[] {
    this.spinnerBlocks = [];
    return this.progressLines().map((line) => {
      if (line.kind === 'output') {
        if (line.text === '') return blankRow();
        const text = currentTheme.fg('textMuted', line.text);
        return indented(OUTPUT_INDENT.length, truncatedLine(text, width - OUTPUT_INDENT.length));
      }
      const marker = markerBlock(line.marker);
      if (line.running === true) this.spinnerBlocks.push(marker);
      return hangingRow(marker, textBlock(...spansFromAnsi(line.text)));
    });
  }

  private progressLines(): ProgressLine[] {
    const progress = this.progress;
    switch (progress.phase) {
      case 'entered':
      case 'moved': {
        const headline =
          progress.phase === 'moved'
            ? `Moved session to worktree ${progress.name}`
            : `Entered worktree ${progress.name}`;
        return [
          textLine(currentTheme.fg('success', SUCCESS_MARK), currentTheme.fg('text', headline)),
          ...arrivalNotes(progress).map((note) => textLine(MESSAGE_INDENT, currentTheme.fg('warning', note))),
        ];
      }
      case 'move_failed':
        return [
          textLine(
            currentTheme.fg('error', FAILURE_MARK),
            currentTheme.fg('text', `Created worktree ${progress.name}, couldn't move session`),
          ),
          textLine(MESSAGE_INDENT, currentTheme.fg('error', progress.reason)),
          textLine(
            MESSAGE_INDENT,
            currentTheme.fg(
              'textMuted',
              `Session stays in ${abbreviateHome(progress.sourceDir)}. Run /worktree to open ${progress.name}.`,
            ),
          ),
        ];
      case 'cancelled':
        return [
          textLine(
            currentTheme.fg('textDim', STATUS_BULLET),
            currentTheme.fg('textDim', `Cancelled. Staying in ${abbreviateHome(progress.sourceDir)}.`),
          ),
        ];
      case 'creating':
      case 'stopped': {
        const title = progress.name === undefined ? 'Creating worktree' : `Creating worktree ${progress.name}`;
        const bullet = currentTheme.fg(progress.phase === 'creating' ? 'primary' : 'textDim', STATUS_BULLET);
        return [
          textLine(bullet, currentTheme.fg('text', title)),
          ...progress.rows.flatMap((row) => this.rowLines(row)),
        ];
      }
    }
  }

  private rowLines(row: WorktreeProgressRow): ProgressLine[] {
    if (row.step === 'include' && row.status === 'done' && row.copiedFiles.length === 0) return [];
    const marker =
      row.status === 'running'
        ? this.runningMarker()
        : MESSAGE_INDENT +
          (row.status === 'done'
            ? currentTheme.fg('success', SUCCESS_MARK)
            : currentTheme.fg('error', FAILURE_MARK));
    const output = row.status === 'failed' ? (row.output ?? []).slice(-WORKTREE_ERROR_OUTPUT_LINES) : [];
    return [
      { kind: 'text', marker, text: rowLabel(row), running: row.status === 'running' },
      ...output.map((line): ProgressLine => ({ kind: 'output', text: line })),
    ];
  }

  private runningMarker(): string {
    return MESSAGE_INDENT + currentTheme.fg('primary', `${this.spinner.current} `);
  }
}

function textLine(marker: string, text: string): ProgressLine {
  return { kind: 'text', marker, text };
}

function rowLabel(row: WorktreeProgressRow): string {
  const text = (value: string): string => currentTheme.fg('text', value);
  const detail = (value: string): string => currentTheme.fg('textDim', `  ${value}`);
  switch (row.step) {
    case 'check': {
      const sourceDir = abbreviateHome(row.sourceDir);
      return text(
        row.status === 'running' ? `Checking ${sourceDir}` : row.status === 'done' ? `Checked ${sourceDir}` : `Couldn't check ${sourceDir}`,
      );
    }
    case 'add': {
      const path = abbreviateHome(row.path);
      if (row.status === 'running') return text(`Creating ${path}`);
      if (row.status === 'failed') return text(`Couldn't create ${path}`);
      return text(`Created ${path}`) + detail(`detached at ${row.head.slice(0, WORKTREE_SHORT_SHA_LENGTH)}`);
    }
    case 'include': {
      if (row.status === 'running') return text(`Copying files from ${INCLUDE_FILE}`);
      if (row.status === 'failed') return text(`Couldn't copy files from ${INCLUDE_FILE}`);
      const count = row.copiedFiles.length;
      const listed = row.copiedFiles.slice(0, WORKTREE_LISTED_FILES).join(', ');
      const more = count > WORKTREE_LISTED_FILES ? ` +${String(count - WORKTREE_LISTED_FILES)} more` : '';
      return text(`Copied ${String(count)} ${count === 1 ? 'file' : 'files'} from ${INCLUDE_FILE}`) + detail(`${listed}${more}`);
    }
  }
}

function arrivalNotes(progress: Extract<WorktreeProgress, { phase: 'entered' | 'moved' }>): string[] {
  const notes: string[] = [];
  if (progress.sourceDirty) {
    notes.push(`Uncommitted changes in ${abbreviateHome(progress.sourceDir)} stay there.`);
  }
  if (progress.missingSubdir !== undefined) {
    const verb = progress.phase === 'moved' ? 'continues' : 'starts';
    notes.push(`${progress.missingSubdir} doesn't exist at this commit, so the session ${verb} at the worktree root.`);
  }
  return notes;
}

function wrapped(prefix: string, text: string, width: number): string[] {
  const indent = ' '.repeat(visibleWidth(prefix));
  return wrapTextWithAnsi(text, Math.max(1, width - indent.length)).map((line, index) =>
    index === 0 ? `${prefix}${line}` : `${indent}${line}`,
  );
}
