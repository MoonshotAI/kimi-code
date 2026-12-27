const MAX_ENTRIES = 100;

export class PromptHistory {
  private newestFirst: readonly string[] = [];

  get entries(): readonly string[] {
    return this.newestFirst;
  }

  add(text: string): void {
    const entry = text.trim();
    if (entry === '') return;
    const others = this.newestFirst.filter((other) => other !== entry);
    this.newestFirst = [entry, ...others].slice(0, MAX_ENTRIES);
  }

  clear(): void {
    this.newestFirst = [];
  }
}
