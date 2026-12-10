export const TERMINAL_MINIMUM_CONTRAST_RATIO = 4.5;

export const TERMINAL_ANSI_SLOTS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

export type TerminalAnsiSlot = (typeof TERMINAL_ANSI_SLOTS)[number];

export interface TerminalTheme {
  background: string;
  foreground: string;
  cursor: string;
  selectionBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

export const TERMINAL_THEME_TOKENS: Readonly<Record<keyof TerminalTheme, string>> = {
  background: '--color-bg',
  foreground: '--color-text',
  cursor: '--color-accent',
  selectionBackground: '--color-accent-soft',
  black: '--color-term-black',
  red: '--color-danger',
  green: '--color-success',
  yellow: '--color-warning',
  blue: '--color-term-blue',
  magenta: '--color-term-magenta',
  cyan: '--color-term-cyan',
  white: '--color-term-white',
  brightBlack: '--color-term-bright-black',
  brightRed: '--color-term-bright-red',
  brightGreen: '--color-term-bright-green',
  brightYellow: '--color-term-bright-yellow',
  brightBlue: '--color-term-bright-blue',
  brightMagenta: '--color-term-bright-magenta',
  brightCyan: '--color-term-bright-cyan',
  brightWhite: '--color-term-bright-white',
};

export const TERMINAL_THEME_FALLBACKS: Readonly<{ light: Readonly<TerminalTheme>; dark: Readonly<TerminalTheme> }> = {
  light: {
    background: '#ffffff',
    foreground: '#1a1a1a',
    cursor: '#1783ff',
    selectionBackground: '#e8f3ff',
    black: '#24292f',
    red: '#c0392b',
    green: '#0e7a38',
    yellow: '#a9610a',
    blue: '#0969da',
    magenta: '#8250df',
    cyan: '#1b7c83',
    white: '#57606a',
    brightBlack: '#656d76',
    brightRed: '#a40e26',
    brightGreen: '#116329',
    brightYellow: '#7d4e00',
    brightBlue: '#0550ae',
    brightMagenta: '#6639ba',
    brightCyan: '#13646c',
    brightWhite: '#424a53',
  },
  dark: {
    background: '#121212',
    foreground: '#d9d9d9',
    cursor: '#1a88ff',
    selectionBackground: 'rgba(26, 136, 255, 0.1)',
    black: '#484f58',
    red: '#f85149',
    green: '#3fb950',
    yellow: '#d29922',
    blue: '#1a88ff',
    magenta: '#d2a8ff',
    cyan: '#76e3ea',
    white: '#d9d9d9',
    brightBlack: '#8b949e',
    brightRed: '#ff7b72',
    brightGreen: '#56d364',
    brightYellow: '#f2cc60',
    brightBlue: '#79c0ff',
    brightMagenta: '#e2c5ff',
    brightCyan: '#a5f3fc',
    brightWhite: '#f0f6fc',
  },
};

export function readTerminalTheme(dark: boolean, root?: Element | null): TerminalTheme {
  const fallback = dark ? TERMINAL_THEME_FALLBACKS.dark : TERMINAL_THEME_FALLBACKS.light;
  const target = root ?? (typeof document !== 'undefined' ? document.documentElement : null);
  const style = target && typeof getComputedStyle === 'function' ? getComputedStyle(target) : null;
  const read = (key: keyof TerminalTheme): string => {
    const value = style?.getPropertyValue(TERMINAL_THEME_TOKENS[key]).trim() ?? '';
    return value === '' ? fallback[key] : value;
  };
  return {
    background: read('background'),
    foreground: read('foreground'),
    cursor: read('cursor'),
    selectionBackground: read('selectionBackground'),
    black: read('black'),
    red: read('red'),
    green: read('green'),
    yellow: read('yellow'),
    blue: read('blue'),
    magenta: read('magenta'),
    cyan: read('cyan'),
    white: read('white'),
    brightBlack: read('brightBlack'),
    brightRed: read('brightRed'),
    brightGreen: read('brightGreen'),
    brightYellow: read('brightYellow'),
    brightBlue: read('brightBlue'),
    brightMagenta: read('brightMagenta'),
    brightCyan: read('brightCyan'),
    brightWhite: read('brightWhite'),
  };
}
