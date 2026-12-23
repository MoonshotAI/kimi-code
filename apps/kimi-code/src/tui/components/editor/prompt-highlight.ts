import { findInlineSkillTokens } from '../../utils/inline-skill-tokens';
import { goalCommandPathRanges, leadingSlashTokenRange } from './custom-editor';
import type { TextPoint } from './prompt-input';
import type { TextRange } from './prompt-text';

export function commandRanges(text: string, skillNames: ReadonlySet<string>): TextRange[] {
  const command = commandRangesAtStart(text);
  const afterCommand = command[0]?.end ?? 0;
  const isKnownSkill = (name: string): boolean =>
    skillNames.has(name) || skillNames.has(`skill:${name}`);
  const skills: TextRange[] = [];
  for (let slash = text.indexOf('/'); slash !== -1; slash = text.indexOf('/', slash + 1)) {
    if (slash < afterCommand || !isWordStart(text, slash)) continue;
    const end = wordEnd(text, slash);
    if (!isKnownSkill(text.slice(slash + 1, end))) continue;
    const startsLine = slash === 0 || text[slash - 1] === '\n';
    const from = startsLine ? slash : slash - 1;
    const [token] = findInlineSkillTokens(text.slice(from, end), {
      isKnownSkill,
      includeLeading: true,
    });
    if (token !== undefined) skills.push({ start: from + token.start, end: from + token.end });
  }
  return [...command, ...skills];
}

function isWordStart(text: string, offset: number): boolean {
  return offset === 0 || /\s/.test(text[offset - 1]!);
}

function wordEnd(text: string, start: number): number {
  const length = text.slice(start).search(/\s/);
  return length === -1 ? text.length : start + length;
}

function commandRangesAtStart(text: string): TextRange[] {
  const firstLine = text.split('\n', 1)[0] ?? '';
  const name = leadingSlashTokenRange(firstLine);
  if (name === null) return [];
  if (firstLine.slice(name.start, name.end) !== '/goal') return [name];
  return [name, ...goalCommandPathRanges(firstLine, name.end)];
}

export function argumentHint(
  text: string,
  caret: TextPoint,
  hints: ReadonlyMap<string, string>,
): string | undefined {
  const [, name, space] = /^\/(\S+)( ?)$/.exec(text) ?? [];
  const hint = name === undefined ? undefined : hints.get(name);
  if (hint === undefined || caret.col !== text.length) return undefined;
  return space === '' ? ` ${hint}` : hint;
}
