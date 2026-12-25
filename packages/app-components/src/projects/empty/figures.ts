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
const ink = (d: string, kind = ''): string => `<path class="ink ${kind}" d="${d}" pathLength="1"/>`;
const group = (kind: string, ...body: string[]): string => `<g class="${kind}">${body.join('')}</g>`;
const nth = (kind: string, n: number, style: string, ...body: string[]): string =>
  `<g class="${kind}" style="--n:${n};${style}">${body.join('')}</g>`;
const placed = (transform: string, ...body: string[]): string => `<g transform="${transform}">${body.join('')}</g>`;
const cut = (x: number, y: number, w: number, h: number, ...body: string[]): string =>
  `<svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="${x} ${y} ${w} ${h}">${body.join('')}</svg>`;
const runner = (kind: string, x: number, y: number): string => group(kind, group('ry', circle(x, y, 3.8, 'dot x')));
const lines = (x: number, y: number, step: number, widths: readonly number[], kind = 'q', first = kind): string =>
  widths.map((w, index) => path(`M${x} ${y + index * step}h${w}`, index === 0 ? first : kind)).join('');
const hill = (x: number, y: number, w: number, h: number, kind = 'q'): string =>
  path(`M${x} ${y + h}l${w * 0.32} ${-h * 0.62} ${w * 0.2} ${h * 0.34} ${w * 0.2} ${-h * 0.56} ${w * 0.28} ${h * 0.84}`, kind);
const folder = (x: number, y: number, w: number, h: number, kind = 's'): string =>
  path(
    `M${x} ${y + h - 2.5}V${y + 2.5}a2.5 2.5 0 0 1 2.5-2.5h${w * 0.24}l3 3H${x + w - 2.5}a2.5 2.5 0 0 1 2.5 2.5V${y + h - 2.5}`
    + `a2.5 2.5 0 0 1-2.5 2.5H${x + 2.5}a2.5 2.5 0 0 1-2.5-2.5Z`,
    kind,
  );
const pin = (x: number, y: number): string => path(`M${x} ${y}v5`) + circle(x, y, 2.6, 'dot x');
const PEN_BIG = 'M-5.8 6.8l1.1-4.6L6.6-9.1a2 2 0 0 1 2.8 0l.7.7a2 2 0 0 1 0 2.8L-1.2 5.7ZM4.4-6.9 7.9-3.4';
const BRANCHES = (x: number, end: number): string =>
  `M${x} 32H${x + 9}C${x + 17} 32 ${x + 15} 12.5 ${x + 23} 12.5H${end}M${x} 32H${end}M${x} 32H${x + 9}C${x + 17} 32 ${x + 15} 51.5 ${x + 23} 51.5H${end}`;

function badge(x: number, y: number, glyph: string, kind: '' | 'x'): string {
  const c = x + 13;
  return rect(x, y + 4, 26, 44, 4, `s ${kind}`)
    + path(`M${c - 3.5} ${y + 8.5}h7`, kind)
    + circle(c, y + 23.5, 8.5, `${kind || 'q'} g`)
    + placed(`translate(${c} ${y + 23.5}) scale(.68)`, path(glyph, kind))
    + path(`M${c - 7.5} ${y + 37.5}h15`, kind)
    + path(`M${c - 4.5} ${y + 42.5}h9`, 'q');
}
const lanyard = (x: number, y: number): string =>
  path(`M${x + 6} 4.25 ${x + 11.5} ${y + 3.5}M${x + 20} 4.25 ${x + 14.5} ${y + 3.5}`, 'q');

const BARS = [[12.5, 16], [23.75, 27], [35, 21], [46.25, 39], [57.5, 31], [68.75, 51], [80, 36]] as const;

const DRAWINGS: Record<FigureName, (id: string) => string> = {
  instructions: () =>
    path(BRANCHES(43, 70), 'q')
    + rect(4.75, 7.5, 38, 51.75, 4, 's')
    + rect(15.25, 4.75, 17, 6.5, 2.5, 's f')
    + ink('M11.5 19.5h17', 'x line')
    + lines(11.5, 26.5, 7, [24, 20, 24])
    + path('M11.5 50h8', 'q')
    + group('pen', placed('translate(33.5 47)', path(PEN_BIG, 's')))
    + [4.75, 24.25, 43.75].map((y, n) =>
      rect(70, y, 21.25, 15.5, 3, 's') + ink(`M74.5 ${y + 5.25}h8`, `x c${n + 1}`) + path(`M74.5 ${y + 10.25}h12`, 'q'),
    ).join(''),
  files: () =>
    path('M8 40V16a4 4 0 0 1 4-4H84a4 4 0 0 1 4 4V40', 's q')
    + placed('rotate(-5 24 40)', rect(13, 8.5, 22, 36, 3, 's'), rect(16.5, 12.5, 15, 11, 1.5, 'q g'), hill(17.5, 14, 13, 8.5), path('M17 28.5h12', 'q'))
    + placed('rotate(5 72 40)', rect(61, 8.5, 22, 36, 3, 's'), placed('translate(72 18) scale(.72)', path(CODE, 'q')), lines(65.5, 26.5, 5, [13, 9]))
    + cut(
      0, 0, 96, 59,
      group(
        'drop',
        path('M39.5 4.75H53L59.5 11.25V44H36.5V7.75a3 3 0 0 1 3-3Z', 's x'),
        path('M53 4.75V8.75a2.5 2.5 0 0 0 2.5 2.5h4', 'x'),
        lines(41, 14.5, 5.5, [8, 14, 11]),
      ),
    )
    + group(
      'front',
      rect(4.75, 31.5, 86.5, 27.75, 4, 's f'),
      rect(35, 39.5, 26, 11.5, 2.5, 's'),
      path('M40 45.25h16', 'q'),
      [10.5, 85.5].flatMap((x) => [37.25, 53.5].map((y) => circle(x, y, 0.9, 'dot q fine'))).join(''),
    ),
  made: () =>
    rect(4.75, 4.75, 86.5, 54.5, 4, 's q')
    + nth('sheet', 0, '', placed('rotate(-4 21 14)', rect(11, 14, 20.5, 33, 2.5, 's'), path('M15 25h6'), lines(15, 31, 5, [12.5, 12.5, 8])))
    + nth('sheet', 2, '', placed('rotate(4 75 14)', rect(64.5, 14, 20.5, 33, 2.5, 's'), path('M68.5 41.5h12.5', 'q'), path('M70.5 37v-5M74.75 37v-10M79 37v-14')))
    + nth(
      'sheet', 1, '',
      rect(35, 17, 26, 34.5, 2.5, 's'),
      rect(38.75, 21, 18.5, 14.5, 1.5, 'q g'),
      circle(52.5, 25.25, 1.5, 'q'),
      hill(39.75, 24, 16.5, 10.5),
      lines(39, 41, 5, [18, 11]),
    )
    + path('M21 12.5C30 20 39 20 48 15.5 57 20 66 20 75 12.5', 'x')
    + ([[21, 12.5], [48, 15.5], [75, 12.5]] as const).map(([x, y], n) => nth('pin', n, '', pin(x, y))).join(''),
  roles: () =>
    ([[4.75, 11.25, CODE], [65.25, 11.25, PEN], [35, 7, EYE]] as const).map(([x, y, glyph], n) =>
      lanyard(x, y) + badge(x, y, glyph, '') + group(`on on${n + 1}`, badge(x, y, glyph, 'x')),
    ).join(''),
  memory: () =>
    path('M8 14.5V56.25C22 53.5 38 54 48 59.25 58 54 74 53.5 88 56.25V14.5', 'q')
    + path('M48 12.5C38 6.75 20 6.25 4.75 9.25V52C20 49.25 38 49.75 48 55Z', 's')
    + path('M48 12.5C58 6.75 76 6.25 91.25 9.25V52C76 49.25 58 49.75 48 55Z', 's')
    + ([[17.5, 41.5, 1.9], [24.5, 36, 1], [31.5, 41.5, 1.9], [38.5, 41.5, 1.9], [45, 27, 0]] as const)
      .map(([y, e, d]) => path(`M11.5 ${y}Q${(11.5 + e) / 2} ${y - 1.6} ${e} ${y + d}`, 'q')).join('')
    + path('M54.5 19.4C62 16.4 71 16 80 16.6', 'q')
    + path('M54.5 26.4C62 23.4 71 23 84.5 23.7', 'q')
    + ink('M54.5 33.4C60 31.2 66 30.4 72 30.4', 'x line')
    + path('M76 7.6V19l3.25-2.75L82.5 19V7.9', 's')
    + group('pen', placed('translate(79.5 35.5)', path('M-6.9 7.4l1.1-4.6L6.6-9.6a2 2 0 0 1 2.8 0l.7.7a2 2 0 0 1 0 2.8L-2.3 6.3ZM4.4-7.4 7.9-3.9', 's'))),
  threads: () =>
    path(BRANCHES(28, 56), 'q')
    + circle(16.25, 32, 11.5, 's f')
    + placed('translate(16.25 32)', path('M-5-5.5H5L3.2-.5H-3.2ZM-2-.5-2.6 6M2-.5 2.6 6M-4.5 6h9M0-5.5v-2.5'))
    + [4.75, 24.25, 43.75].map((y) => rect(56, y, 35.25, 15.5, 3.5, 's')).join('')
    + circle(63, 12.5, 2.6, 'dot x pop run1')
    + path('M69 10.25h17M69 15h11', 'q')
    + path('M60.6 32l1.8 1.9 3.2-3.7')
    + path('M69 29.75h13M69 34.5h17', 'q')
    + circle(63, 51.5, 2.4, 'q wait')
    + circle(63, 51.5, 2.6, 'dot x pop run3')
    + path('M69 49.25h17M69 54h8', 'q'),
  worktrees: () =>
    path('M4.75 55.5H91.25')
    + ink('M13 55.5C25 55.5 20 18 31 18', 'x branch')
    + ink('M65 18C76 18 71 55.5 83 55.5', 'x branch2')
    + path('M29 55.5C38 55.5 35 41 43 41H53C61 41 58 55.5 67 55.5', 'q')
    + group('tree', folder(31, 4.75, 34, 26.5, 's x'), path('M31 13.25h34', 'x'), placed('translate(48 22.25) scale(.75)', path(CODE, 'x')))
    + [13, 29, 67].map((x) => circle(x, 55.5, 3.1, 's')).join('')
    + circle(83, 55.5, 3.6, 'dot x pop merge')
    + circle(48, 41, 2.6, 's q'),
  norepo: () =>
    group(
      'grow',
      path('M44 49H91.25M44 49C56 49 52 17 64 17H91.25', 'q d'),
      ([[67, 49], [83, 49], [76, 17]] as const).map(([x, y]) => circle(x, y, 3.1, 's q')).join(''),
    )
    + folder(10, 4.75, 37, 30, 's q')
    + folder(4.75, 13.5, 38.5, 45.75, 's')
    + path('M4.75 23.5h38.5', 'q')
    + lines(11, 32, 6.5, [18, 24, 12])
    + group('plus', circle(43.25, 49, 7, 's x'), path('M43.25 45.75v6.5M40 49h6.5', 'x')),
  search: () =>
    rect(4.75, 4.75, 72, 54.5, 4, 's')
    + path('M5.5 15.5V8.75a3.25 3.25 0 0 1 3.25-3.25H72.75A3.25 3.25 0 0 1 76 8.75V15.5Z', 'tone')
    + path('M4.75 15.5h72', 'q')
    + [10.5, 15, 19.5].map((x) => circle(x, 10.1, 1.2, 'dot q fine')).join('')
    + ([[20.5, 22, 13], [32, 16, 20], [43.5, 24, 15]] as const)
      .map(([y, a, b]) => rect(10.5, y, 7, 7, 1.75, 'q g') + path(`M22.5 ${y + 1.75}h${a}M22.5 ${y + 5.75}h${b}`, 'q')).join('')
    + group(
      'lens',
      path('M78.6 47.1 89.4 57.9', 'x w'),
      circle(66, 34.5, 17, 's x'),
      path('M58 30.5h16M58 38.5h10', 'q d'),
      path('M53.5 30a14 14 0 0 1 8-7.6', 'q'),
    ),
  usage: () =>
    path('M4.75 4.75V55.25a4 4 0 0 0 4 4H91.25')
    + path('M10 16.5H91.25M10 30.5H91.25M10 44.5H91.25', 'q d')
    + cut(0, 0, 96, 60, ...BARS.map(([x, h], n) => {
      const k = n === 5 ? 'x' : '';
      return nth('bar', n, `--h:${h}px`, rect(x, 59.25 - h, 8, h, 2, `s ${k || 'f'}`), path(`M${x + 2.5} ${59.25 - h + 4.5}h3`, k || 'q'));
    })),
  archive: () =>
    ([[13, -5, '', 8], [65, 5, '', 7], [31, -1.5, '', 10], [47.5, 2, 'x', 9]] as const).map(([x, a, k, w]) => {
      const card = placed(`rotate(${a} ${x + 9} 24)`, rect(x, 6.5, 18, 24, 2.5, `s ${k}`), path(`M${x + 4} 11.5h${w}`, k || 'q'));
      return k ? group('lift', card) : card;
    }).join('')
    + rect(8.5, 30, 79, 29.25, 3.5, 's')
    + rect(4.75, 20.5, 86.5, 11.5, 3, 's f')
    + rect(34, 38, 28, 13.5, 2.5, 's f')
    + path('M39 42.75h18M39 47h11', 'q')
    + path('M14.5 53.5h9M72.5 53.5h9M14.5 48.5h5M76.5 48.5h5', 'q'),
  folder: () =>
    path('M4.75 48V8.25a3.5 3.5 0 0 1 3.5-3.5H27a3.5 3.5 0 0 1 2.6 1.15L33 9.6a3.5 3.5 0 0 0 2.6 1.15H87.75a3.5 3.5 0 0 1 3.5 3.5V48', 's q')
    + cut(0, -20, 96, 79, group('sheet', rect(27, 17, 42, 34, 3, 's x d'), path('M34 24.5h14', 'x'), path('M34 30.5h28', 'q')))
    + path(
      'M4.75 30.5a3.5 3.5 0 0 1 3.5-3.5H26a3.5 3.5 0 0 1 2.7 1.3L32.4 32.9A3.5 3.5 0 0 0 35.1 34.2H60.9A3.5 3.5 0 0 0 63.6 32.9L67.3 28.3'
      + 'A3.5 3.5 0 0 1 70 27H87.75a3.5 3.5 0 0 1 3.5 3.5V55.75a3.5 3.5 0 0 1-3.5 3.5H8.25a3.5 3.5 0 0 1-3.5-3.5Z',
      's f',
    )
    + rect(36, 42, 24, 9.5, 2.5, 's')
    + path('M41 46.75h14', 'q'),
  projects: () =>
    group('fan1', placed('translate(3.2 0) rotate(-9 24 60)', rect(9, 13, 32, 42, 4, 's'), lines(15, 21, 6.5, [10, 15, 12])))
    + group('fan2', placed('translate(-3.2 0) rotate(9 72 60)', rect(55, 13, 32, 42, 4, 's'), circle(79.5, 21, 2.75, 'q'), lines(66, 30, 6.5, [15, 11])))
    + rect(29, 4.75, 38, 54.5, 4.5, 's')
    + path('M35.5 12.5h12')
    + path('M35.5 18.5h20', 'q')
    + path('M38 38H40.5C46 38 45 28 50.5 28H54M38 38H57M38 38H40.5C46 38 45 48 50.5 48H53', 'q')
    + circle(38, 38, 2.75, 's')
    + ([[57, 28], [60, 38], [56, 48]] as const).map(([x, y]) => circle(x, y, 2.6, 'dot x')).join(''),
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
      + lines(x - 4, y - 5, 5, [5, 8, 6], 'q', 'x')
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
