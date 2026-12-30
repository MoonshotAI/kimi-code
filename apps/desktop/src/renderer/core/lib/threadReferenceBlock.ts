const REFERENCED_THREADS = /\n*<referenced_threads>[\s\S]*?<\/referenced_threads>\s*/g;

export function withoutThreadReferenceBlock(text: string): string {
  if (!text.includes('<referenced_threads>')) return text;
  return text.replaceAll(REFERENCED_THREADS, '').trimEnd();
}
