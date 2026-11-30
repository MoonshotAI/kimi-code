import { clearCache, measureNaturalWidth, prepareWithSegments } from '@chenglou/pretext';

const textWidthCache = new Map<string, number>();

export function cssPx(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function measureTextWidth(text: string, style: CSSStyleDeclaration): number {
  if (!text) return 0;
  const font = `${style.fontStyle || 'normal'} ${style.fontWeight || '400'} ${style.fontSize} ${style.fontFamily}`;
  const letterSpacing = style.letterSpacing === 'normal' ? 0 : cssPx(style.letterSpacing);
  const key = `${font}\0${letterSpacing}\0${text}`;
  const cached = textWidthCache.get(key);
  if (cached !== undefined) return cached;
  try {
    const width = measureNaturalWidth(prepareWithSegments(text, font, { letterSpacing }));
    if (textWidthCache.size >= 4096) textWidthCache.clear();
    textWidthCache.set(key, width);
    return width;
  } catch {
    return 0;
  }
}

export function clearTextWidthCache(): void {
  textWidthCache.clear();
  clearCache();
}
