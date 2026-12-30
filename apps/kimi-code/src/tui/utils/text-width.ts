import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@moonshot-ai/pi-tui';

const HAN = /\p{Script=Han}/u;

export function wrapWords(text: string, width: number): string[] {
  const maxWidth = Math.max(1, width);
  const words = text
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .map((word) => (HAN.test(word) ? word : truncateToWidth(word, maxWidth, '…')));
  return words.length === 0 ? [] : wrapTextWithAnsi(words.join(' '), maxWidth);
}

export function padEndToWidth(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - visibleWidth(text)));
}
