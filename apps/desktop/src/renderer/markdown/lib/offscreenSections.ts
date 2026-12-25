export const MEASURED_SECTION = 'data-md-measured';

const LATE_HEIGHT = /!\[|<img|\$|\\[([]|(?:`{3,}|~{3,})[ \t]*(?:mermaid|infographic|d2)/i;

export interface OffscreenSections {
  update: (sections: readonly (string | null)[]) => void;
  resize: () => void;
  stop: () => void;
}

export function createOffscreenSections(root: HTMLElement): OffscreenSections {
  let sections: readonly (string | null)[] = [];
  let frame = 0;
  let width = root.clientWidth;

  function mark(): void {
    for (const [index, text] of sections.entries()) {
      if (index === sections.length - 1 || text === null || LATE_HEIGHT.test(text)) continue;
      root.children[index]?.setAttribute(MEASURED_SECTION, '');
    }
  }

  function schedule(): void {
    cancelAnimationFrame(frame);
    if (sections.length < 2) return;
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(mark);
    });
  }

  function clear(): void {
    cancelAnimationFrame(frame);
    for (const child of root.children) child.removeAttribute(MEASURED_SECTION);
  }

  return {
    update(next) {
      sections = next;
      if (next.length < 2) clear();
      else schedule();
    },
    resize() {
      if (root.clientWidth === width) return;
      width = root.clientWidth;
      clear();
      schedule();
    },
    stop() {
      sections = [];
      clear();
    },
  };
}
