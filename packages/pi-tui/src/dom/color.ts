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

/** The colors a style can set. */
export type StyleColor = Color | ThemeColor | AlphaColor;

export function themeColor(name: string): ThemeColor {
	return Object.freeze({ kind: "theme", name });
}

export function withAlpha(color: Color | ThemeColor, alpha: number): AlphaColor {
	if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) throw new Error(`alpha must be between 0 and 1: ${alpha}`);
	return Object.freeze({ kind: "alpha", color, alpha });
}

/** Colors by name. Elements name them with themeColor(), and the document paints the ones of its `theme`. */
export class Theme {
	readonly colors: Readonly<Record<string, Color>>;

	constructor(colors: Readonly<Record<string, Color>>) {
		this.colors = Object.freeze({ ...colors });
	}
}
