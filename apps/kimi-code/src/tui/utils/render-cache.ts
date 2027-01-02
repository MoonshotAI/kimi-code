let enabled = process.env['KIMI_TUI_NO_RENDER_CACHE'] !== '1';

export function isRenderCacheEnabled(): boolean {
  return enabled;
}

export function setRenderCacheEnabled(value: boolean): void {
  enabled = value;
}

export class WidthRenderCache {
  private entry: { readonly width: number; readonly lines: string[] } | undefined;

  clear(): void {
    this.entry = undefined;
  }

  render(width: number, compute: (safeWidth: number) => string[]): string[] {
    const safeWidth = Math.max(0, width);
    if (safeWidth <= 0) return [''];
    if (enabled && this.entry?.width === safeWidth) {
      return this.entry.lines;
    }
    const lines = compute(safeWidth);
    if (enabled) {
      this.entry = { width: safeWidth, lines };
    }
    return lines;
  }
}
