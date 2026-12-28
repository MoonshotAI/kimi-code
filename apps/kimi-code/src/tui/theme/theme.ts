import { rgbToAnsi16, rgbToAnsi256 } from '@moonshot-ai/pi-tui';
import chalk, { type ChalkInstance } from 'chalk';

import { SGR_FAINT, SGR_NORMAL_INTENSITY, SGR_SEQUENCE } from '#/tui/constant/terminal';

import type { ColorPalette } from './colors';
import { darkColors } from './colors';
import { colorDistance, mixColors, parseHexColor } from './color-mix';
import { deriveHoverBackground } from './hover-color';

export type ColorToken = keyof ColorPalette;

export type PointerLook = 'hovered' | 'pressed';

export const POINTER_TEXT_ALPHA: Readonly<Record<PointerLook, number>> = { hovered: 0.08, pressed: 0.14 };

export class Theme {
  private _palette: ColorPalette;
  private _terminalBackground: string | undefined;

  constructor(palette: ColorPalette) {
    this._palette = palette;
  }

  get palette(): ColorPalette {
    return this._palette;
  }

  setPalette(palette: ColorPalette): void {
    this._palette = palette;
  }

  color(token: ColorToken): string {
    return this._palette[token];
  }

  setTerminalBackground(background: string | undefined): void {
    this._terminalBackground = background;
  }

  terminalBackground(): string {
    return this._terminalBackground ?? (this.isLight() ? '#FFFFFF' : '#000000');
  }

  isLight(): boolean {
    const strong = this.color('textStrong');
    return colorDistance(strong, '#000000') < colorDistance(strong, '#FFFFFF');
  }

  hoverBackground(): string | undefined {
    return this._terminalBackground === undefined
      ? undefined
      : deriveHoverBackground(this._terminalBackground, this.color('textStrong'));
  }

  pointerBackground(look: PointerLook): string | undefined {
    return this._terminalBackground === undefined
      ? undefined
      : mixColors(this._terminalBackground, this.color('text'), POINTER_TEXT_ALPHA[look]);
  }

  fg(token: ColorToken, text: string): string {
    return fgStyle(this._palette[token])(text);
  }

  boldFg(token: ColorToken, text: string): string {
    return fgStyle(this._palette[token]).bold(text);
  }

  dimFg(token: ColorToken, text: string): string {
    return fgStyle(this._palette[token]).dim(text);
  }

  italicFg(token: ColorToken, text: string): string {
    return fgStyle(this._palette[token]).italic(text);
  }

  underlineFg(token: ColorToken, text: string): string {
    return fgStyle(this._palette[token]).underline(text);
  }

  strikethroughFg(token: ColorToken, text: string): string {
    return fgStyle(this._palette[token]).strikethrough(text);
  }

  bg(token: ColorToken, text: string): string {
    return bgStyle(this._palette[token])(text);
  }

  bold(text: string): string {
    return chalk.bold(text);
  }

  dim(text: string): string {
    return chalk.dim(text);
  }

  italic(text: string): string {
    return chalk.italic(text);
  }

  underline(text: string): string {
    return chalk.underline(text);
  }

  strikethrough(text: string): string {
    return chalk.strikethrough(text);
  }

  fade(text: string): string {
    if (chalk.level === 0 || text.length === 0) return text;
    const faded = text.replaceAll(SGR_SEQUENCE, (sequence: string, params: string) =>
      endsFaint(params) ? `${sequence}${SGR_FAINT}` : sequence,
    );
    return `${SGR_FAINT}${faded}${SGR_NORMAL_INTENSITY}`;
  }
}

const CHALK_ANSI16_FG = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'blackBright',
  'redBright',
  'greenBright',
  'yellowBright',
  'blueBright',
  'magentaBright',
  'cyanBright',
  'whiteBright',
] as const;

const CHALK_ANSI16_BG = [
  'bgBlack',
  'bgRed',
  'bgGreen',
  'bgYellow',
  'bgBlue',
  'bgMagenta',
  'bgCyan',
  'bgWhite',
  'bgBlackBright',
  'bgRedBright',
  'bgGreenBright',
  'bgYellowBright',
  'bgBlueBright',
  'bgMagentaBright',
  'bgCyanBright',
  'bgWhiteBright',
] as const;

function resolveHexStyle(hex: string, background: boolean): ChalkInstance {
  const rgb = parseHexColor(hex);
  if (rgb !== undefined) {
    if (chalk.level === 2) {
      const index = rgbToAnsi256(rgb.red, rgb.green, rgb.blue);
      return background ? chalk.bgAnsi256(index) : chalk.ansi256(index);
    }
    if (chalk.level === 1) {
      const index = rgbToAnsi16(rgb.red, rgb.green, rgb.blue);
      return background ? chalk[CHALK_ANSI16_BG[index]!] : chalk[CHALK_ANSI16_FG[index]!];
    }
  }
  return background ? chalk.bgHex(hex) : chalk.hex(hex);
}

export function fgHex(hex: string): ChalkInstance {
  return resolveHexStyle(hex, false);
}

export function bgHex(hex: string): ChalkInstance {
  return resolveHexStyle(hex, true);
}

function fgStyle(hex: string): ChalkInstance {
  return fgHex(hex);
}

function bgStyle(hex: string): ChalkInstance {
  return bgHex(hex);
}

function endsFaint(params: string): boolean {
  const codes = params.split(';');
  for (let index = 0; index < codes.length; index += 1) {
    const code = codes[index]!;
    if (code === '38' || code === '48' || code === '58') {
      const kind = codes[index + 1];
      index += kind === '5' ? 2 : kind === '2' ? 4 : 0;
      continue;
    }
    if (code === '' || code === '22' || Number(code) === 0) return true;
  }
  return false;
}

export const currentTheme = new Theme(darkColors);
