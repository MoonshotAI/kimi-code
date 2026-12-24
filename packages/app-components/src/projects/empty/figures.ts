export const FIGURE_NAMES = [
  'tower',
  'projects',
  'threads',
  'search',
  'instructions',
  'files',
  'made',
  'roles',
  'memory',
  'worktrees',
  'norepo',
  'usage',
  'archive',
  'folder',
] as const;
export type FigureName = (typeof FIGURE_NAMES)[number];
export type EmptyKind = FigureName | 'projects-search' | 'usage-search' | 'files-search' | 'worktrees-search';

export function figureOf(kind: EmptyKind): FigureName {
  return FIGURE_NAMES.find((name) => name === kind) ?? 'search';
}

const CODE = 'M-3.5-3.75-7 0l3.5 3.75M3.5-3.75 7 0 3.5 3.75';
const EYE = 'M-6.75 0C-4-4.75 4-4.75 6.75 0 4 4.75-4 4.75-6.75 0ZM1.75 0a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 0 1 3.5 0Z';
const PEN = 'M-5.25 5.25l.8-3.6L2.6-5.4a1.6 1.6 0 0 1 2.3 0l.5.5a1.6 1.6 0 0 1 0 2.3L-1.65 4.45ZM.9-3.7 3.7-.9';
const GLYPHS = [CODE, EYE, PEN];

const circle = (x: number, y: number, r: number, kind = ''): string => `<circle class="${kind}" cx="${x}" cy="${y}" r="${r}"/>`;
const rect = (x: number, y: number, w: number, h: number, radius: number, kind = ''): string =>
  `<rect class="${kind}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}"/>`;
const path = (d: string, kind = ''): string => `<path class="${kind}" d="${d}"/>`;
const group = (kind: string, ...body: string[]): string => `<g class="${kind}">${body.join('')}</g>`;
const placed = (transform: string, ...body: string[]): string => `<g transform="${transform}">${body.join('')}</g>`;
const cut = (x: number, y: number, w: number, h: number, ...body: string[]): string =>
  `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}">${body.join('')}</svg>`;
const runner = (kind: string, x: number, y: number): string => group(kind, group('ry', circle(x, y, 3.8, 'dot x')));
const lines = (x: number, y: number, step: number, widths: readonly number[], first = 'q'): string =>
  widths.map((w, index) => path(`M${x} ${y + index * step}h${w}`, index === 0 ? first : 'q')).join('');

const DRAWINGS: Record<FigureName, (id: string) => string> = {
  threads: () =>
    path('M15 32H20C31 32 31 13 42 13H74.5M15 32H83.5M15 32H20C31 32 31 51 42 51H65.5', 'q')
    + circle(12, 32, 3.25, 's')
    + runner('t1', 78, 13)
    + runner('t2', 87, 32)
    + runner('t3', 69, 51),
  made: () =>
    path('M13 46H18C29 46 29 32 40 32H50', 'q')
    + circle(10, 46, 3.25, 's')
    + runner('m1', 10, 46)
    + rect(58, 8, 28, 38, 4, 's')
    + ['m3', 'm2'].map((kind) => group(kind, rect(52, 14, 28, 38, 4, 's'), lines(59, 24, 7, [9, 14, 14, 10], 'x'))).join(''),
  files: () =>
    path('M18 50V20a4 4 0 0 1 4-4h12.5a4 4 0 0 1 2.8 1.2l2.6 2.6a4 4 0 0 0 2.8 1.2H74a4 4 0 0 1 4 4V50', 's q')
    + cut(
      0, -30, 96, 80,
      placed('rotate(-5 40 30)', rect(27, 12, 23, 32, 3, 's'), lines(32, 19, 5, [8, 13])),
      placed('rotate(4 58 30)', group('f1', rect(46, 9, 23, 32, 3, 's x'), lines(51, 16, 5, [8, 13]))),
    )
    + rect(18, 30, 60, 27, 4, 's'),
  instructions: () =>
    [86, 78, 70, 62].map((end, n) => group(
      `i${n + 1}`,
      path(`M${10 - n} ${9 + n * 10}H${30 - n * 3}C${41 - n * 3} ${9 + n * 10} ${41 - n * 3} ${25 + n * 10} ${52 - n * 3} ${25 + n * 10}H${end - 6}`, n === 0 ? 'x' : 'q'),
      circle(end - 6, 25 + n * 10, 2.5, `dot ${n === 0 ? 'x' : 'q'}`),
    )).join(''),
  roles: () =>
    GLYPHS.map((d, n) => placed(
      `translate(${19 + n * 29} 32)`,
      group(`r${n + 1}`, circle(0, 0, 11.5, 's q'), path(d, 'q'), group('on', circle(0, 0, 11.5, 's x'), path(d, 'x'))),
    )).join(''),
  memory: () =>
    rect(26, 7, 46, 50, 5, 's')
    + [17, 27, 37, 47].map((y) => path(`M22.5 ${y}h7`)).join('')
    + cut(
      36, 13, 30, 39,
      group(
        'n0',
        lines(38, 18, 9.5, [24, 17, 21, 24, 17, 21, 24]),
        [24, 17, 21, 24].map((w, n) => path(`M38 ${46.5 + n * 9.5}h${w}`, `x n${n + 1}`)).join(''),
      ),
    ),
  worktrees: () =>
    path('M7 47H89', 'q')
    + path('M16 47C28 47 28 18 40 18H56C68 18 68 47 80 47')
    + circle(16, 47, 3.25, 's')
    + circle(80, 47, 3.25, 's')
    + group('w2', circle(80, 47, 3.25, 's x'))
    + runner('w1', 48, 18),
  norepo: () =>
    path('M24 47H89', 'q d')
    + path('M16 47C28 47 28 18 40 18H56C68 18 68 47 80 47', 'q d o1')
    + group('o2', circle(16, 47, 3.25, 'x'))
    + circle(16, 47, 3.8, 'dot x'),
  search: (id) => {
    const rows = (kind: string): string =>
      [46, 60, 50, 38].map((w, n) => circle(14, 14 + n * 12, 1.75, `dot ${kind}`) + path(`M22 ${14 + n * 12}h${w}`, kind)).join('');
    const magnified = placed('translate(-21 -9.1) scale(1.35)', rows(''));
    return rows('q')
      + group(
        's1',
        path('M69.4 35.4 77 43', 'x'),
        circle(60, 26, 13, 's'),
        `<g clip-path="url(#${id})">${group('s2', magnified)}</g>`,
        circle(60, 26, 13, 'x'),
      )
      + `<clipPath id="${id}"><circle cx="60" cy="26" r="12.5"/></clipPath>`;
  },
  usage: () =>
    cut(16, 0, 80, 64, ...[64, 45, 31, 17].map((w, n) => group(`u${n + 1}`, rect(-40, 7 + n * 14, 56 + w, 8, 2.5, n === 0 ? 's x' : 's'))))
    + path('M16 3V61', 'q'),
  archive: () =>
    ([[14, 34], [26, 39], [38, 31], [50, 35]] as const).map(([x, h], n) => group(
      `a${n + 1}`,
      rect(x, 55 - h, 10, h, 2.5, n === 1 ? 's x' : 's'),
      path(`M${x + 3.5} ${63 - h}h3`, n === 1 ? 'x' : 'q'),
    )).join('')
    + group('a5', placed('rotate(-13 68.5 55)', rect(68.5, 21, 10, 34, 2.5, 's'), path('M72 29h3', 'q')))
    + path('M7 55.75H89', 'q'),
  folder: () =>
    path('M17 51V19a4 4 0 0 1 4-4h11.5a4 4 0 0 1 2.8 1.2l2.6 2.6a4 4 0 0 0 2.8 1.2H69a4 4 0 0 1 4 4v8', 's q')
    + cut(0, 0, 96, 40, group('d1', rect(37, 7, 24, 40, 3, 's x d')))
    + path('M17.3 53.2 24.7 32.6A4 4 0 0 1 28.5 30H81.6a3 3 0 0 1 2.8 4L77.2 54.4A4 4 0 0 1 73.4 57H20a2.9 2.9 0 0 1-2.7-3.8Z', 's'),
  projects: () =>
    group('p1', placed('rotate(-13 48 66)', rect(24, 12, 30, 40, 4, 's'), lines(30, 21, 7, [9, 16])))
    + group('p2', placed('rotate(13 48 66)', rect(42, 12, 30, 40, 4, 's'), circle(65, 20, 2.5, 'q')))
    + rect(33, 11, 30, 42, 4, 's')
    + path('M40 32H41.5C46 32 45 23 49.5 23H53M40 32H55M40 32H41.5C46 32 45 41 49.5 41H51', 'q')
    + circle(40, 32, 2.25, 's')
    + ([[54, 23], [57, 32], [52, 41]] as const).map(([x, y]) => circle(x, y, 2.25, 'dot x')).join(''),
  tower: () =>
    path('M30 48H34C50 48 50 16 66 16H124M30 48H132M30 48H34C50 48 50 80 66 80H116', 'q')
    + ['h1', 'h2', 'h3'].map((kind) => runner(kind, 20, 48)).join('')
    + ([[16, 134], [48, 142], [80, 126]] as const).map(([y, x], n) => {
      const glyph = GLYPHS[n]!;
      return placed(
        `translate(78 ${y})`,
        circle(0, 0, 11, 's'),
        path(glyph),
        group(`b${n + 1}`, circle(0, 0, 11, 's x'), path(glyph, 'x')),
      )
      + rect(x - 9, y - 12, 18, 24, 3.5, 's')
      + lines(x - 4, y - 5, 5, [5, 8, 6], 'x')
      + group(`c${n + 1}`, rect(x - 9, y - 12, 18, 24, 3.5, 'x'));
    }).join('')
    + circle(20, 48, 13, 's')
    + circle(20, 48, 5, 'dot x'),
};

export function figureMarkup(name: FigureName, id: string): string {
  return DRAWINGS[name](id);
}

export function figureViewBox(name: FigureName): string {
  return name === 'tower' ? '0 0 160 96' : '0 0 96 64';
}
