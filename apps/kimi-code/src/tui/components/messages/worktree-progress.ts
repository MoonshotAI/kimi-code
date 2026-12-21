import { truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from '@moonshot-ai/pi-tui';
import {
  Box,
  DOM_ELEMENT,
  Span,
  TextBlock,
  themeColor,
  type DomComponent,
} from '@moonshot-ai/pi-tui/dom';

import { WORKTREE_LISTED_FILES, WORKTREE_SHORT_SHA_LENGTH } from '#/constant/worktree';
import { MESSAGE_INDENT } from '#/tui/constant/rendering';
import { FAILURE_MARK, STATUS_BULLET, SUCCESS_MARK } from '#/tui/constant/symbols';
import { WORKTREE_ERROR_OUTPUT_LINES } from '#/tui/constant/worktree';
import { currentTheme, type ColorToken } from '#/tui/theme';
import { setBoxChildren } from '#/tui/utils/message-lines';
import { SpinnerTicker } from '#/tui/utils/spinner-ticker';
import { abbreviateHome } from '#/utils/paths';
import { createMarkerContentDom } from './marker-row-dom';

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

const INCLUDE_FILE = '.worktreeinclude';

interface StepDomSlot {
  readonly box: Box;
  readonly markSpan: Span;
  readonly mainSpan: Span;
  readonly detailSpan: Span;
  readonly outputBox: Box;
  readonly outputLines: TextBlock[];
  running: boolean;
}

interface NoteDomSlot {
  readonly box: Box;
  readonly block: TextBlock;
}

interface WorktreeDom {
  readonly root: Box;
  readonly headMarkerBlock: TextBlock;
  readonly headTextBlock: TextBlock;
  readonly stepSlots: StepDomSlot[];
  readonly noteSlots: NoteDomSlot[];
}

export class WorktreeProgressComponent implements Component, DomComponent {
  private progress: WorktreeProgress = { phase: 'creating', rows: [] };
  private readonly spinner: SpinnerTicker;
  private dom: WorktreeDom | undefined;

  constructor(onTick: () => void) {
    this.spinner = new SpinnerTicker(() => {
      this.syncRunningSpinners();
      onTick();
    });
  }

  update(progress: WorktreeProgress): void {
    this.progress = progress;
    if (progress.phase === 'creating' && progress.rows.some((row) => row.status === 'running')) {
      this.spinner.start();
    } else {
      this.spinner.stop();
    }
    this.syncDom();
  }

  invalidate(): void {}

  dispose(): void {
    this.spinner.dispose();
  }

  [DOM_ELEMENT](): Box {
    if (this.dom !== undefined) return this.dom.root;
    const root = new Box();
    root.style.paddingTop = 1;

    const head = createMarkerContentDom({ paddingTop: 0, markerWidth: MESSAGE_INDENT.length });
    const headTextBlock = new TextBlock();
    head.content.append(headTextBlock);
    root.append(head.root);

    this.dom = {
      root,
      headMarkerBlock: head.markerBlock,
      headTextBlock,
      stepSlots: [],
      noteSlots: [],
    };
    this.syncDom();
    return root;
  }

  private syncRunningSpinners(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const text = `${this.spinner.current} `;
    for (const slot of dom.stepSlots) {
      if (!slot.box.hidden && slot.running && slot.markSpan.textContent !== text) {
        slot.markSpan.textContent = text;
      }
    }
  }

  private ensureStepSlot(dom: WorktreeDom, index: number): StepDomSlot {
    while (dom.stepSlots.length <= index) {
      const box = new Box();
      const row = createMarkerContentDom({
        paddingTop: 0,
        paddingLeft: MESSAGE_INDENT.length,
        markerWidth: 2,
      });
      const markSpan = new Span();
      markSpan.style.userSelect = 'none';
      row.markerBlock.append(markSpan);

      const labelBlock = new TextBlock();
      const mainSpan = new Span();
      mainSpan.style.color = themeColor('text');
      const detailSpan = new Span();
      detailSpan.style.color = themeColor('textDim');
      labelBlock.append(mainSpan, detailSpan);
      row.content.append(labelBlock);

      const outputBox = new Box();
      outputBox.style.paddingLeft = MESSAGE_INDENT.length + 2;
      outputBox.hidden = true;

      box.append(row.root, outputBox);
      dom.stepSlots.push({
        box,
        markSpan,
        mainSpan,
        detailSpan,
        outputBox,
        outputLines: [],
        running: false,
      });
    }
    return dom.stepSlots[index]!;
  }

  private ensureNoteSlot(dom: WorktreeDom, index: number): NoteDomSlot {
    while (dom.noteSlots.length <= index) {
      const box = new Box();
      box.style.paddingLeft = MESSAGE_INDENT.length;
      const block = new TextBlock();
      box.append(block);
      dom.noteSlots.push({ box, block });
    }
    return dom.noteSlots[index]!;
  }

  private setHead(dom: WorktreeDom, mark: string, markColor: ColorToken, title: string, titleColor: ColorToken): void {
    dom.headMarkerBlock.style.color = themeColor(markColor);
    if (dom.headMarkerBlock.textContent !== mark) dom.headMarkerBlock.textContent = mark;
    dom.headTextBlock.style.color = themeColor(titleColor);
    if (dom.headTextBlock.textContent !== title) dom.headTextBlock.textContent = title;
  }

  private syncNotes(dom: WorktreeDom, notes: readonly { readonly text: string; readonly color: ColorToken }[]): Box[] {
    const active: Box[] = [];
    for (let index = 0; index < notes.length; index += 1) {
      const note = notes[index]!;
      const slot = this.ensureNoteSlot(dom, index);
      slot.box.hidden = false;
      slot.block.style.color = themeColor(note.color);
      if (slot.block.textContent !== note.text) slot.block.textContent = note.text;
      active.push(slot.box);
    }
    for (let index = notes.length; index < dom.noteSlots.length; index += 1) {
      dom.noteSlots[index]!.box.hidden = true;
    }
    return active;
  }

  private syncSteps(dom: WorktreeDom, rows: readonly WorktreeProgressRow[]): Box[] {
    const active: Box[] = [];
    let slotIndex = 0;
    for (const row of rows) {
      if (row.step === 'include' && row.status === 'done' && row.copiedFiles.length === 0) {
        continue;
      }
      const slot = this.ensureStepSlot(dom, slotIndex);
      slotIndex += 1;
      slot.box.hidden = false;
      slot.running = row.status === 'running';

      const markToken: ColorToken =
        row.status === 'running' ? 'primary' : row.status === 'done' ? 'success' : 'error';
      const markText =
        row.status === 'running'
          ? `${this.spinner.current} `
          : row.status === 'done'
            ? SUCCESS_MARK
            : FAILURE_MARK;
      slot.markSpan.style.color = themeColor(markToken);
      if (slot.markSpan.textContent !== markText) slot.markSpan.textContent = markText;

      const parts = rowLabelParts(row);
      if (slot.mainSpan.textContent !== parts.main) slot.mainSpan.textContent = parts.main;
      if (parts.detail !== undefined) {
        slot.detailSpan.hidden = false;
        if (slot.detailSpan.textContent !== parts.detail) slot.detailSpan.textContent = parts.detail;
      } else {
        slot.detailSpan.hidden = true;
        if (slot.detailSpan.textContent !== '') slot.detailSpan.textContent = '';
      }

      const output =
        row.status === 'failed' ? (row.output ?? []).slice(-WORKTREE_ERROR_OUTPUT_LINES) : [];
      if (output.length === 0) {
        slot.outputBox.hidden = true;
      } else {
        slot.outputBox.hidden = false;
        while (slot.outputLines.length < output.length) {
          const lineBlock = new TextBlock();
          Object.assign(lineBlock.style, {
            color: themeColor('textMuted'),
            textWrap: 'nowrap',
            textOverflow: 'ellipsis',
          });
          slot.outputLines.push(lineBlock);
        }
        for (let i = 0; i < output.length; i += 1) {
          const block = slot.outputLines[i]!;
          if (block.textContent !== output[i]!) block.textContent = output[i]!;
        }
        setBoxChildren(slot.outputBox, slot.outputLines.slice(0, output.length));
      }
      active.push(slot.box);
    }
    for (let index = slotIndex; index < dom.stepSlots.length; index += 1) {
      dom.stepSlots[index]!.box.hidden = true;
      dom.stepSlots[index]!.running = false;
    }
    return active;
  }

  private syncDom(): void {
    const dom = this.dom;
    if (dom === undefined) return;
    const headChild = dom.root.children[0]!;
    const progress = this.progress;

    switch (progress.phase) {
      case 'entered':
      case 'moved': {
        const headline =
          progress.phase === 'moved'
            ? `Moved session to worktree ${progress.name}`
            : `Entered worktree ${progress.name}`;
        this.setHead(dom, SUCCESS_MARK, 'success', headline, 'text');
        this.syncSteps(dom, []);
        const notes = this.syncNotes(
          dom,
          arrivalNotes(progress).map((text) => ({ text, color: 'warning' as const })),
        );
        setBoxChildren(dom.root, [headChild, ...notes]);
        return;
      }
      case 'move_failed': {
        this.setHead(
          dom,
          FAILURE_MARK,
          'error',
          `Created worktree ${progress.name}, couldn't move session`,
          'text',
        );
        this.syncSteps(dom, []);
        const notes = this.syncNotes(dom, [
          { text: progress.reason, color: 'error' },
          {
            text: `Session stays in ${abbreviateHome(progress.sourceDir)}. Run /worktree to open ${progress.name}.`,
            color: 'textMuted',
          },
        ]);
        setBoxChildren(dom.root, [headChild, ...notes]);
        return;
      }
      case 'cancelled': {
        this.setHead(
          dom,
          STATUS_BULLET,
          'textDim',
          `Cancelled. Staying in ${abbreviateHome(progress.sourceDir)}.`,
          'textDim',
        );
        this.syncSteps(dom, []);
        this.syncNotes(dom, []);
        setBoxChildren(dom.root, [headChild]);
        return;
      }
      case 'creating':
      case 'stopped': {
        const title =
          progress.name === undefined ? 'Creating worktree' : `Creating worktree ${progress.name}`;
        this.setHead(
          dom,
          STATUS_BULLET,
          progress.phase === 'creating' ? 'primary' : 'textDim',
          title,
          'text',
        );
        this.syncNotes(dom, []);
        const steps = this.syncSteps(dom, progress.rows);
        setBoxChildren(dom.root, [headChild, ...steps]);
        return;
      }
    }
  }

  render(width: number): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth === 0) return [''];
    const lines = ['', ...this.renderProgress(safeWidth)];
    return lines.map((line) => truncateToWidth(line, safeWidth, '…'));
  }

  private renderProgress(width: number): string[] {
    const progress = this.progress;
    switch (progress.phase) {
      case 'entered':
      case 'moved': {
        const headline =
          progress.phase === 'moved'
            ? `Moved session to worktree ${progress.name}`
            : `Entered worktree ${progress.name}`;
        return [
          ...wrapped(currentTheme.fg('success', SUCCESS_MARK), currentTheme.fg('text', headline), width),
          ...arrivalNotes(progress).flatMap((note) =>
            wrapped(MESSAGE_INDENT, currentTheme.fg('warning', note), width),
          ),
        ];
      }
      case 'move_failed':
        return [
          ...wrapped(
            currentTheme.fg('error', FAILURE_MARK),
            currentTheme.fg('text', `Created worktree ${progress.name}, couldn't move session`),
            width,
          ),
          ...wrapped(MESSAGE_INDENT, currentTheme.fg('error', progress.reason), width),
          ...wrapped(
            MESSAGE_INDENT,
            currentTheme.fg(
              'textMuted',
              `Session stays in ${abbreviateHome(progress.sourceDir)}. Run /worktree to open ${progress.name}.`,
            ),
            width,
          ),
        ];
      case 'cancelled':
        return wrapped(
          currentTheme.fg('textDim', STATUS_BULLET),
          currentTheme.fg('textDim', `Cancelled. Staying in ${abbreviateHome(progress.sourceDir)}.`),
          width,
        );
      case 'creating':
      case 'stopped': {
        const title =
          progress.name === undefined ? 'Creating worktree' : `Creating worktree ${progress.name}`;
        const bullet = currentTheme.fg(
          progress.phase === 'creating' ? 'primary' : 'textDim',
          STATUS_BULLET,
        );
        return [
          ...wrapped(bullet, currentTheme.fg('text', title), width),
          ...progress.rows.flatMap((row) => this.renderRow(row, width)),
        ];
      }
    }
  }

  private renderRow(row: WorktreeProgressRow, width: number): string[] {
    if (row.step === 'include' && row.status === 'done' && row.copiedFiles.length === 0) return [];
    const mark =
      row.status === 'running'
        ? currentTheme.fg('primary', `${this.spinner.current} `)
        : row.status === 'done'
          ? currentTheme.fg('success', SUCCESS_MARK)
          : currentTheme.fg('error', FAILURE_MARK);
    const rowLines = wrapped(`${MESSAGE_INDENT}${mark}`, rowLabel(row), width);
    const output =
      row.status === 'failed' ? (row.output ?? []).slice(-WORKTREE_ERROR_OUTPUT_LINES) : [];
    return [
      ...rowLines,
      ...output.map((line) =>
        truncateToWidth(currentTheme.fg('textMuted', `${MESSAGE_INDENT}  ${line}`), width, '…'),
      ),
    ];
  }
}

function rowLabelParts(row: WorktreeProgressRow): { readonly main: string; readonly detail?: string } {
  switch (row.step) {
    case 'check': {
      const sourceDir = abbreviateHome(row.sourceDir);
      return {
        main:
          row.status === 'running'
            ? `Checking ${sourceDir}`
            : row.status === 'done'
              ? `Checked ${sourceDir}`
              : `Couldn't check ${sourceDir}`,
      };
    }
    case 'add': {
      const path = abbreviateHome(row.path);
      if (row.status === 'running') return { main: `Creating ${path}` };
      if (row.status === 'failed') return { main: `Couldn't create ${path}` };
      return {
        main: `Created ${path}`,
        detail: `  detached at ${row.head.slice(0, WORKTREE_SHORT_SHA_LENGTH)}`,
      };
    }
    case 'include': {
      if (row.status === 'running') return { main: `Copying files from ${INCLUDE_FILE}` };
      if (row.status === 'failed') return { main: `Couldn't copy files from ${INCLUDE_FILE}` };
      const count = row.copiedFiles.length;
      const listed = row.copiedFiles.slice(0, WORKTREE_LISTED_FILES).join(', ');
      const more = count > WORKTREE_LISTED_FILES ? ` +${String(count - WORKTREE_LISTED_FILES)} more` : '';
      return {
        main: `Copied ${String(count)} ${count === 1 ? 'file' : 'files'} from ${INCLUDE_FILE}`,
        detail: `  ${listed}${more}`,
      };
    }
  }
}

function rowLabel(row: WorktreeProgressRow): string {
  const parts = rowLabelParts(row);
  const main = currentTheme.fg('text', parts.main);
  return parts.detail === undefined ? main : main + currentTheme.fg('textDim', parts.detail);
}

function arrivalNotes(
  progress: Extract<WorktreeProgress, { phase: 'entered' | 'moved' }>,
): string[] {
  const notes: string[] = [];
  if (progress.sourceDirty) {
    notes.push(`Uncommitted changes in ${abbreviateHome(progress.sourceDir)} stay there.`);
  }
  if (progress.missingSubdir !== undefined) {
    const verb = progress.phase === 'moved' ? 'continues' : 'starts';
    notes.push(
      `${progress.missingSubdir} doesn't exist at this commit, so the session ${verb} at the worktree root.`,
    );
  }
  return notes;
}

function wrapped(prefix: string, text: string, width: number): string[] {
  const indent = ' '.repeat(visibleWidth(prefix));
  return wrapTextWithAnsi(text, Math.max(1, width - indent.length)).map((line, index) =>
    index === 0 ? `${prefix}${line}` : `${indent}${line}`,
  );
}
