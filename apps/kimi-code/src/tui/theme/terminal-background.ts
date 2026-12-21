import type { RgbColor } from "@moonshot-ai/pi-tui";

import { OSC11_RESPONSE } from "#/tui/constant/terminal";

import type { ResolvedTheme } from "./colors";

export function parseOsc11BackgroundTheme(data: string): ResolvedTheme | null {
  const match = OSC11_RESPONSE.exec(data);
  if (match === null) return null;
  const [, r, g, b] = match;
  if (r === undefined || g === undefined || b === undefined) return null;
  return themeOfBackground({ r: channelByte(r), g: channelByte(g), b: channelByte(b) });
}

export function themeOfBackground({ r, g, b }: RgbColor): ResolvedTheme {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 127.5 ? "light" : "dark";
}

export function backgroundHex({ r, g, b }: RgbColor): string {
  return `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, "0").toUpperCase()).join("")}`;
}

function channelByte(hex: string): number {
  const max = (1 << (hex.length * 4)) - 1;
  const value = parseInt(hex, 16);
  return Number.isFinite(value) ? Math.round((value / max) * 255) : 0;
}
