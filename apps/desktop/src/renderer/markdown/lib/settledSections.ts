export const SECTION_MIN_LINES = 60;

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^#{1,6}[ \t]/;
const HTML_LINE = /^ {0,3}<[a-z/!?]/i;
const DEFINITION = /^ {0,3}\[[^\]\n]+\]:/m;

export function splitSettledSections(text: string): string[] {
  if (DEFINITION.test(text)) return [text];
  const sections: string[] = [];
  let sectionStart = 0;
  let sectionLines = 0;
  let previousBlank = false;
  let fence: string | undefined;
  let mathOpen = false;
  for (let start = 0; start < text.length;) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline;
    const line = text.slice(start, end);
    const mark = FENCE.exec(line);
    if (fence !== undefined) {
      if (mark && mark[1]!.startsWith(fence) && mark[2]!.trim() === '') fence = undefined;
    } else if (mark) {
      fence = mark[1]!;
    } else {
      if (HTML_LINE.test(line)) break;
      if (!mathOpen && previousBlank && sectionLines >= SECTION_MIN_LINES && HEADING.test(line)) {
        sections.push(text.slice(sectionStart, start));
        sectionStart = start;
        sectionLines = 0;
      }
      for (const delimiter of line.match(/\$\$|\\\[|\\\]/g) ?? []) {
        mathOpen = delimiter === '$$' ? !mathOpen : delimiter === '\\[';
      }
    }
    previousBlank = line.trim() === '';
    sectionLines += 1;
    start = end + 1;
  }
  sections.push(text.slice(sectionStart));
  return sections;
}
