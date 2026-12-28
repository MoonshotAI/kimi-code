import type { Color } from "../colors.ts";

/** A color of the document's theme, looked up by name when it is painted, as CSS var(--name) is. */
export interface ThemeColor {
	readonly kind: "theme";
	readonly name: string;
}

/** A color painted over the color under it with an opacity from 0 to 1, as CSS alpha(from <color> / <alpha>) is. */
export interface AlphaColor {
	readonly kind: "alpha";
	readonly color: Color | ThemeColor;
	readonly alpha: number;
}

/**
 * Two colors mixed when painted, as CSS color-mix(in srgb, a, b p%) mixes them with p = ratio × 100: `ratio` of `b` and
 * the rest of `a`, so 0 paints `a` and 1 paints `b`. Theme colors in it are looked up when it is painted, so the frame
 * that paints a new theme mixes the new theme's colors.
 *
 * Unlike CSS:
 * - It always mixes in sRGB, where color-mix() mixes in the color space it names.
 * - Each mix rounds every channel to a whole number from 0 to 255, so a mix of a mix rounds twice, where CSS keeps the
 *   fractions.
 */
export interface MixColor {
	readonly kind: "mix";
	readonly a: Color | ThemeColor | MixColor;
	readonly b: Color | ThemeColor | MixColor;
	readonly ratio: number;
}

/** The colors a style can set. */
export type StyleColor = Color | ThemeColor | AlphaColor | MixColor;

export function themeColor(name: string): ThemeColor {
	return Object.freeze({ kind: "theme", name });
}

/** The color with an opacity. As in CSS, an `alpha` below 0 or above 1 counts as 0 or 1, and NaN as 0. */
export function withAlpha(color: Color | ThemeColor, alpha: number): AlphaColor {
	return Object.freeze({ kind: "alpha", color, alpha: clampToUnit(alpha) });
}

function clampToUnit(value: number): number {
	return Number.isNaN(value) ? 0 : Math.max(0, Math.min(1, value));
}

/** Mixes `ratio` of `b` into `a`, as MixColor describes. `ratio` is kept from 0 to 1, as `alpha` is in withAlpha(). */
export function colorMix(
	a: Color | ThemeColor | MixColor,
	b: Color | ThemeColor | MixColor,
	ratio: number,
): MixColor {
	return Object.freeze({ kind: "mix", a, b, ratio: clampToUnit(ratio) });
}

/** Colors by name. Elements name them with themeColor(), and the document paints the ones of its `theme`. */
export class Theme {
	readonly colors: Readonly<Record<string, Color>>;

	constructor(colors: Readonly<Record<string, Color>>) {
		this.colors = Object.freeze({ ...colors });
	}
}
