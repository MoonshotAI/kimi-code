export type SpecFormat = 'legacy' | 'ledger-v1';

export function specFormatFromRequirements(markdown: string): SpecFormat {
  const match = /^Spec-Format:\s*(\S+)\s*$/.exec(formatLine(markdown));
  return match?.[1]?.toLowerCase() === 'ledger-v1' ? 'ledger-v1' : 'legacy';
}

export function validateSpecFormat(markdown: string): string | undefined {
  const line = formatLine(markdown);
  const match = /^Spec-Format:\s*(\S+)\s*$/.exec(line);
  if (match === null) return undefined;
  const value = match[1]?.toLowerCase();
  if (value === 'ledger-v1' || value === 'legacy') return undefined;
  return `unknown Spec-Format: ${match[1] ?? ''}`;
}

function formatLine(markdown: string): string {
  return (markdown.replace(/^\uFEFF/, '').split('\n').find((line) => line.trim() !== '') ?? '').trim();
}

export function specExitNeedsApproval(format: SpecFormat, mode: 'manual' | 'auto' | 'yolo'): boolean {
  return format === 'ledger-v1' || mode !== 'auto';
}
