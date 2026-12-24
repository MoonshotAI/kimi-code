let context: CanvasRenderingContext2D | null | undefined;

function canvasWidth(font: string): ((text: string) => number) | undefined {
  if (context === undefined) {
    context = typeof OffscreenCanvas === 'undefined' ? null : (document.createElement('canvas').getContext('2d') ?? null);
  }
  const target = context;
  if (target === null) return undefined;
  return (text) => {
    target.font = font;
    return target.measureText(text).width;
  };
}

export function measurerFor(el: HTMLElement): ((text: string) => number) | undefined {
  const style = getComputedStyle(el);
  return canvasWidth(`${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`);
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function tailLength(name: string, total: number): number {
  const extension = /\.[a-z0-9]{1,8}$/i.exec(name)?.[0].length ?? 0;
  return Math.min(total, extension + 4);
}

export function shortenMiddle(name: string, width: number, measure: (text: string) => number): string {
  if (width <= 0 || measure(name) <= width) return name;
  const letters = [...segmenter.segment(name)].map((part) => part.segment);
  const total = letters.length;
  for (let tail = tailLength(name, total); tail >= 0; tail -= 1) {
    const end = letters.slice(total - tail).join('');
    let low = 0;
    let high = total - tail;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (measure(`${letters.slice(0, middle).join('')}…${end}`) <= width) low = middle;
      else high = middle - 1;
    }
    if (low > 0) return `${letters.slice(0, low).join('')}…${end}`;
  }
  return '…';
}
