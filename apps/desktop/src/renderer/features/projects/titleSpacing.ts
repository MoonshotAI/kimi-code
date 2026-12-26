type Translate = (key: string, params?: Record<string, unknown>, plural?: number) => string;

const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u;
const HAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const NARROW = /[A-Za-z0-9]/;
const OPEN = '\uE000';
const CLOSE = '\uE001';

export function gapBetween(left: string, gap: string, right: string): string {
  const last = /[\s\S]$/u.exec(left.slice(-2))?.[0];
  const first = /^[\s\S]/u.exec(right.slice(0, 2))?.[0];
  if (last === undefined || first === undefined) return gap;
  if (WIDE.test(last) && WIDE.test(first)) return '';
  if ((HAN.test(last) && NARROW.test(first)) || (NARROW.test(last) && HAN.test(first))) return gap === '' ? ' ' : gap;
  return gap;
}

export function spaceAround(before: string, name: string, after: string): { before: string; after: string } {
  if (name === '') return { before, after };
  const head = before.replace(/ +$/, '');
  const tail = after.replace(/^ +/, '');
  return {
    before: head + gapBetween(head, before.slice(head.length), name),
    after: gapBetween(name, after.slice(0, after.length - tail.length), tail) + tail,
  };
}

export function titled(t: Translate, key: string, params: Record<string, unknown>, plural?: number): string {
  const marked = Object.fromEntries(Object.entries(params).map(([name, value]) => [name, typeof value === 'string' ? `${OPEN}${value}${CLOSE}` : value]));
  const text = plural === undefined ? t(key, marked) : t(key, marked, plural);
  const pieces = text.split(new RegExp(`[${OPEN}${CLOSE}]`));
  if (pieces.length % 2 === 0) return pieces.join('');
  for (let at = 1; at < pieces.length; at += 2) {
    const { before, after } = spaceAround(pieces[at - 1]!, pieces[at]!, pieces[at + 1]!);
    pieces[at - 1] = before;
    pieces[at + 1] = after;
  }
  return pieces.join('');
}

export function joinLines(text: string): string {
  return text.replaceAll(/\s+/g, (gap, at: number, whole: string) => gapBetween(whole.slice(0, at), ' ', whole.slice(at + gap.length)));
}
