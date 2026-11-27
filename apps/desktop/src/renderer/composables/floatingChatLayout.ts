export type FloatingChatState = 'open' | 'collapsed' | 'minimized';
export type FloatingChatCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export type FloatingChatResizeAxis = 'x' | 'y' | 'xy';

export interface FloatingChatSize {
  width: number;
  height: number;
}

export interface FloatingChatRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface FloatingChatLayout {
  state: FloatingChatState;
  corner: FloatingChatCorner;
  size: FloatingChatSize;
}

export const FLOATING_CHAT_MARGIN = 16;
export const FLOATING_CHAT_MIN: FloatingChatSize = { width: 320, height: 280 };
export const FLOATING_CHAT_DEFAULT: FloatingChatLayout = {
  state: 'open',
  corner: 'bottom-right',
  size: { width: 420, height: 560 },
};

const STATES: readonly FloatingChatState[] = ['open', 'collapsed', 'minimized'];
const CORNERS: readonly FloatingChatCorner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

export function isRightCorner(corner: FloatingChatCorner): boolean {
  return corner === 'top-right' || corner === 'bottom-right';
}

export function isBottomCorner(corner: FloatingChatCorner): boolean {
  return corner === 'bottom-left' || corner === 'bottom-right';
}

export function clampFloatingChatSize(size: FloatingChatSize, area: FloatingChatRect): FloatingChatSize {
  const maxWidth = Math.max(FLOATING_CHAT_MIN.width, area.width - FLOATING_CHAT_MARGIN * 2);
  const maxHeight = Math.max(FLOATING_CHAT_MIN.height, area.height - FLOATING_CHAT_MARGIN * 2);
  return {
    width: Math.round(Math.min(maxWidth, Math.max(FLOATING_CHAT_MIN.width, size.width))),
    height: Math.round(Math.min(maxHeight, Math.max(FLOATING_CHAT_MIN.height, size.height))),
  };
}

export function floatingChatCornerRect(
  corner: FloatingChatCorner,
  size: FloatingChatSize,
  area: FloatingChatRect,
): FloatingChatRect {
  const fitted = clampFloatingChatSize(size, area);
  const left = isRightCorner(corner)
    ? area.left + area.width - FLOATING_CHAT_MARGIN - fitted.width
    : area.left + FLOATING_CHAT_MARGIN;
  const top = isBottomCorner(corner)
    ? area.top + area.height - FLOATING_CHAT_MARGIN - fitted.height
    : area.top + FLOATING_CHAT_MARGIN;
  return { left, top, width: fitted.width, height: fitted.height };
}

export function nearestFloatingChatCorner(rect: FloatingChatRect, area: FloatingChatRect): FloatingChatCorner {
  const right = rect.left + rect.width / 2 > area.left + area.width / 2;
  const bottom = rect.top + rect.height / 2 > area.top + area.height / 2;
  if (bottom) return right ? 'bottom-right' : 'bottom-left';
  return right ? 'top-right' : 'top-left';
}

export function clampFloatingChatRect(rect: FloatingChatRect, area: FloatingChatRect): FloatingChatRect {
  const maxLeft = Math.max(area.left, area.left + area.width - rect.width);
  const maxTop = Math.max(area.top, area.top + area.height - rect.height);
  return {
    left: Math.min(maxLeft, Math.max(area.left, rect.left)),
    top: Math.min(maxTop, Math.max(area.top, rect.top)),
    width: rect.width,
    height: rect.height,
  };
}

export function resizeFloatingChat(
  start: FloatingChatSize,
  corner: FloatingChatCorner,
  axis: FloatingChatResizeAxis,
  dx: number,
  dy: number,
  area: FloatingChatRect,
): FloatingChatSize {
  const growX = isRightCorner(corner) ? -dx : dx;
  const growY = isBottomCorner(corner) ? -dy : dy;
  return clampFloatingChatSize(
    {
      width: axis === 'y' ? start.width : start.width + growX,
      height: axis === 'x' ? start.height : start.height + growY,
    },
    area,
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function finitePositive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function parseFloatingChatLayout(raw: unknown): FloatingChatLayout {
  if (!isRecord(raw)) return FLOATING_CHAT_DEFAULT;
  const state = STATES.find((s) => s === raw.state) ?? FLOATING_CHAT_DEFAULT.state;
  const corner = CORNERS.find((c) => c === raw.corner) ?? FLOATING_CHAT_DEFAULT.corner;
  const size = isRecord(raw.size) ? raw.size : {};
  return {
    state,
    corner,
    size: {
      width: finitePositive(size.width) ?? FLOATING_CHAT_DEFAULT.size.width,
      height: finitePositive(size.height) ?? FLOATING_CHAT_DEFAULT.size.height,
    },
  };
}
