export interface HighlightPart {
  text: string;
  match: boolean;
}

export function splitHighlightParts(text: string, query: string): HighlightPart[] {
  const trimmed = query.trim();
  if (trimmed === '') return [{ text, match: false }];
  const index = text.toLocaleLowerCase().indexOf(trimmed.toLocaleLowerCase());
  if (index < 0) return [{ text, match: false }];
  return [
    { text: text.slice(0, index), match: false },
    { text: text.slice(index, index + trimmed.length), match: true },
    { text: text.slice(index + trimmed.length), match: false },
  ].filter((part) => part.text !== '');
}
