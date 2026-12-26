export const SECTION_MIN_LINES = 60;

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const HEADING = /^#{1,6}[ \t]/;
const HTML_OR_CONTAINER_LINE = /^ {0,3}(?:<[a-z/!?]|:::)/i;
const ESCAPE_OR_CODE_SPAN = /\\.|(`+)(?!`).*?[^`]\1(?!`)/g;
const TASK_BOX = /^\s*(?:[-*+]|\d+[.)])\s+\[[ x]\]\s/i;
const REFERENCE_OR_OPEN_CODE = /`|\[[^\]]*(?:\](?!\([^\s()<>]*(?: "[^"]*")?\))|$)/;

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

export function splitSettledSections(text: string): string[] {
  const sections: string[] = [];
  let sectionStart = 0;
  let sectionLines = 0;
  let previousBlank = false;
  let fence: { indent: number; mark: string } | undefined;
  let mathOpen = false;
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline;
    const line = text.slice(start, end);
    const blank = line.trim() === '';
    const match = FENCE.exec(line);
    if (fence !== undefined) {
      if (!blank && indentOf(line) < fence.indent) break;
      if (match && match[2]!.startsWith(fence.mark) && match[3]!.trim() === '') fence = undefined;
    } else if (match && !(match[2]!.startsWith('`') && match[3]!.includes('`'))) {
      fence = { indent: match[1]!.length, mark: match[2]! };
    } else {
      if (HTML_OR_CONTAINER_LINE.test(line)) break;
      if (!mathOpen && previousBlank && sectionLines >= SECTION_MIN_LINES && HEADING.test(line)) {
        sections.push(text.slice(sectionStart, start));
        sectionStart = start;
        sectionLines = 0;
      }
      const prose = line.replace(ESCAPE_OR_CODE_SPAN, match => (match.startsWith('\\') ? match : '')).replace(TASK_BOX, '');
      for (const delimiter of prose.match(/\$\$|\\\[|\\\]/g) ?? []) {
        mathOpen = delimiter === '$$' ? !mathOpen : delimiter === '\\[';
      }
      if (REFERENCE_OR_OPEN_CODE.test(prose.replace(/\\./g, ''))) break;
    }
    previousBlank = blank;
    sectionLines += 1;
    start = end + 1;
  }
  sections.push(text.slice(sectionStart));
  return sections;
}
