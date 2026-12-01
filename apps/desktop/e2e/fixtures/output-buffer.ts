const SCAN_OVERLAP = 512;

export interface OutputBuffer {
  /** Appends a chunk and returns the window a pattern match may span. */
  append(chunk: string): string;
  text(): string;
  readonly truncated: boolean;
}

export function createOutputBuffer(limit: number): OutputBuffer {
  let text = '';
  let tail = '';
  let truncated = false;
  return {
    append(chunk: string): string {
      if (text.length >= limit) {
        truncated = true;
      } else {
        const room = limit - text.length;
        if (chunk.length > room) {
          text += chunk.slice(0, room);
          truncated = true;
        } else {
          text += chunk;
        }
      }
      const window = tail + chunk;
      tail = window.slice(-SCAN_OVERLAP);
      return window;
    },
    text: () => text,
    get truncated() {
      return truncated;
    },
  };
}
