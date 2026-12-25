import { computeDiffLines } from '#/tui/components/media/diff-preview';
import { OUTCOME_MAX_LINES } from '#/tui/constant/rendering';
import { t } from '#/tui/i18n';
import type { ToolCallBlockData, ToolResultBlockData } from '#/tui/types';

import { goalStatusChip } from './goal';
import { parseGlobOutput, parseGrepOutput, searchNoticeOnly } from './grep-output';
import { parseReadMediaOutput, readMediaChip } from './media';
import { nonEmptyLines } from './outcome';
import { isSpilledToolOutput, strArg, stripSpillPointer } from './types';
import { waitForChip } from './wait-for';

export type ChipProvider = (toolCall: ToolCallBlockData, result: ToolResultBlockData) => string;

export function countNonEmptyLines(text: string): number {
  if (text.length === 0) return 0;
  let n = 0;
  for (const line of text.split('\n')) if (line.length > 0) n++;
  return n;
}

function pluralize(n: number, singular: string, plural?: string, partial = false): string {
  return `${String(n)}${partial ? '+' : ''} ${n === 1 ? singular : (plural ?? `${singular}s`)}`;
}

function lineCount(n: number): string {
  return t({ en: pluralize(n, 'line'), zh: `${String(n)} 行` });
}

function fileCount(n: number, partial: boolean): string {
  return t({
    en: pluralize(n, 'file', undefined, partial),
    zh: `${String(n)}${partial ? '+' : ''} 个文件`,
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export interface EditStats {
  readonly added: number;
  readonly removed: number;
}

export interface WriteStats {
  readonly lines: number;
}

export function computeEditStats(args: Record<string, unknown>): EditStats {
  const oldStr = strArg(args, 'old_string');
  const newStr = strArg(args, 'new_string');
  if (oldStr.length === 0 && newStr.length === 0) return { added: 0, removed: 0 };
  const diff = computeDiffLines(oldStr, newStr);
  let added = 0;
  let removed = 0;
  for (const line of diff) {
    if (line.kind === 'add') added++;
    else if (line.kind === 'delete') removed++;
  }
  return { added, removed };
}

export function computeWriteStats(args: Record<string, unknown>): WriteStats {
  const content = strArg(args, 'content');
  const normalized = content.endsWith('\n') ? content.slice(0, -1) : content;
  const lines = normalized.length > 0 ? normalized.split('\n').length : 0;
  return { lines };
}

export function formatEditChip(stats: EditStats): string {
  const parts: string[] = [];
  if (stats.added > 0) parts.push(`+${String(stats.added)}`);
  if (stats.removed > 0) parts.push(`-${String(stats.removed)}`);
  return parts.join(' ');
}

export function formatWriteChip(stats: WriteStats): string {
  return lineCount(stats.lines);
}

const editChip: ChipProvider = (toolCall) => {
  const stats = computeEditStats(toolCall.args);
  if (stats.added === 0 && stats.removed === 0) return '';
  return formatEditChip(stats);
};

const writeChip: ChipProvider = (toolCall) => formatWriteChip(computeWriteStats(toolCall.args));

const readChip: ChipProvider = (toolCall, result) =>
  parseReadMediaOutput(result.output) !== null
    ? readMediaChip(toolCall, result)
    : lineCount(nonEmptyLines(result.output).length);

const bashChip: ChipProvider = (_toolCall, result) => {
  if (result.is_error === true) return '';
  const lines = nonEmptyLines(result.output).length;
  if (lines <= OUTCOME_MAX_LINES) return '';
  return t({ en: pluralize(lines - 1, 'more line'), zh: `还有 ${String(lines - 1)} 行` });
};

const grepChip: ChipProvider = (toolCall, result) => {
  if (searchNoticeOnly(toolCall, result.output)) return '';
  const stats = parseGrepOutput(toolCall, result.output);
  if (stats.files === 0) return t({ en: 'no matches', zh: '没有匹配项' });
  if (stats.mode === 'files_with_matches') return fileCount(stats.files, stats.partial);
  if (stats.matches === null) return fileCount(stats.files, stats.partial);
  const matches = t({
    en: pluralize(stats.matches, 'match', 'matches', stats.partial),
    zh: `${String(stats.matches)}${stats.partial ? '+' : ''} 处匹配`,
  });
  if (stats.filesPartial) return matches;
  return t({
    en:
      stats.files === 1
        ? `${matches} in 1 file`
        : `${matches} across ${pluralize(stats.files, 'file', undefined, stats.partial)}`,
    zh: `${String(stats.files)}${stats.partial ? '+' : ''} 个文件中有 ${matches}`,
  });
};

const globChip: ChipProvider = (toolCall, result) => {
  if (searchNoticeOnly(toolCall, result.output)) return '';
  const { entries, partial } = parseGlobOutput(result.output);
  if (entries.length === 0) return t({ en: 'no files', zh: '没有文件' });
  return fileCount(entries.length, partial);
};

const fetchChip: ChipProvider = (_toolCall, result) =>
  formatBytes(Buffer.byteLength(stripSpillPointer(result.output), 'utf8'));

const webSearchChip: ChipProvider = (_toolCall, result) => {
  const lines = result.output.split('\n').filter((l) => l.trim().length > 0);
  let count = 0;
  for (const line of lines) {
    if (/^\s*(\d+\.|[-*])\s+/.test(line)) count++;
  }
  if (count === 0) {
    return lines.length === 0
      ? t({ en: 'no results', zh: '没有结果' })
      : t({ en: 'web result', zh: '有结果' });
  }
  return t({ en: pluralize(count, 'result'), zh: `${String(count)} 个结果` });
};

const goalStatusOutputChip: ChipProvider = (_toolCall, result) =>
  result.is_error ? '' : goalStatusChip(result.output);

const REGISTRY: Record<string, ChipProvider> = {
  Bash: bashChip,
  Edit: editChip,
  Write: writeChip,
  Read: readChip,
  ReadMediaFile: readMediaChip,
  Grep: grepChip,
  Glob: globChip,
  FetchURL: fetchChip,
  WebSearch: webSearchChip,
  CreateGoal: goalStatusOutputChip,
  GetGoal: goalStatusOutputChip,
  WaitFor: waitForChip,
};

export function pickChip(toolName: string): ChipProvider | undefined {
  return REGISTRY[toolName];
}

export function chipText(toolCall: ToolCallBlockData, result: ToolResultBlockData): string {
  if (isSpilledToolOutput(result.output)) return '';
  return pickChip(toolCall.name)?.(toolCall, result) ?? '';
}
