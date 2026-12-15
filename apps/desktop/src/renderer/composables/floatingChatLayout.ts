export type FloatingChatState = 'open' | 'collapsed';
export type FloatingChatVertical = 'top' | 'bottom';
export type FloatingChatHorizontal = 'left' | 'center' | 'right';

export interface FloatingChatAnchor {
  vertical: FloatingChatVertical;
  horizontal: FloatingChatHorizontal;
}

export interface FloatingChatResizeHandle {
  x?: 'left' | 'right';
  y?: 'top' | 'bottom';
}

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
  minimized: boolean;
  anchor: FloatingChatAnchor;
  size: FloatingChatSize;
}

export const FLOATING_CHAT_MARGIN = 16;
export const FLOATING_CHAT_MINIMIZE_MS = 180;
export const FLOATING_CHAT_MINIMIZED_SCALE = 0.6;
export const FLOATING_CHAT_MIN: FloatingChatSize = { width: 320, height: 280 };
export const FLOATING_CHAT_DEFAULT: FloatingChatLayout = {
  state: 'open',
  minimized: false,
  anchor: { vertical: 'bottom', horizontal: 'right' },
  size: { width: 420, height: 560 },
};

const STATES: readonly FloatingChatState[] = ['open', 'collapsed'];
const VERTICALS: readonly FloatingChatVertical[] = ['top', 'bottom'];
const HORIZONTALS: readonly FloatingChatHorizontal[] = ['left', 'center', 'right'];

export function clampFloatingChatSize(size: FloatingChatSize, area: FloatingChatRect): FloatingChatSize {
  const maxWidth = Math.max(FLOATING_CHAT_MIN.width, area.width - FLOATING_CHAT_MARGIN * 2);
  const maxHeight = Math.max(FLOATING_CHAT_MIN.height, area.height - FLOATING_CHAT_MARGIN * 2);
  return {
    width: Math.round(Math.min(maxWidth, Math.max(FLOATING_CHAT_MIN.width, size.width))),
    height: Math.round(Math.min(maxHeight, Math.max(FLOATING_CHAT_MIN.height, size.height))),
  };
}

export function floatingChatAnchorLeft(
  horizontal: FloatingChatHorizontal,
  width: number,
  area: FloatingChatRect,
): number {
  switch (horizontal) {
    case 'left':
      return area.left + FLOATING_CHAT_MARGIN;
    case 'center':
      return Math.round(area.left + (area.width - width) / 2);
    case 'right':
      return area.left + area.width - FLOATING_CHAT_MARGIN - width;
  }
}

export function floatingChatAnchorRect(
  anchor: FloatingChatAnchor,
  size: FloatingChatSize,
  area: FloatingChatRect,
): FloatingChatRect {
  const fitted = clampFloatingChatSize(size, area);
  const top = anchor.vertical === 'bottom'
    ? area.top + area.height - FLOATING_CHAT_MARGIN - fitted.height
    : area.top + FLOATING_CHAT_MARGIN;
  return { left: floatingChatAnchorLeft(anchor.horizontal, fitted.width, area), top, width: fitted.width, height: fitted.height };
}

export function nearestFloatingChatAnchor(
  point: { x: number; y: number },
  area: FloatingChatRect,
): FloatingChatAnchor {
  const relX = (point.x - area.left) / area.width;
  const relY = (point.y - area.top) / area.height;
  const horizontal: FloatingChatHorizontal = relX < 1 / 3 ? 'left' : relX > 2 / 3 ? 'right' : 'center';
  return { vertical: relY > 0.5 ? 'bottom' : 'top', horizontal };
}

function travelFraction(position: number, start: number, extent: number, size: number): number | null {
  const travel = extent - size;
  return travel < 1 ? null : (position - start) / travel;
}

export function floatingChatDropAnchor(
  card: FloatingChatRect,
  pointer: { x: number; y: number },
  area: FloatingChatRect,
): FloatingChatAnchor {
  const byPointer = nearestFloatingChatAnchor(pointer, area);
  const x = travelFraction(card.left, area.left, area.width, card.width);
  const y = travelFraction(card.top, area.top, area.height, card.height);
  return {
    vertical: y === null ? byPointer.vertical : y > 0.5 ? 'bottom' : 'top',
    horizontal: x === null ? byPointer.horizontal : x < 1 / 3 ? 'left' : x > 2 / 3 ? 'right' : 'center',
  };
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

export function floatingChatResizeHandles(anchor: FloatingChatAnchor): FloatingChatResizeHandle[] {
  const y = anchor.vertical === 'bottom' ? 'top' : 'bottom';
  const xs: ('left' | 'right')[] =
    anchor.horizontal === 'left' ? ['right'] : anchor.horizontal === 'right' ? ['left'] : ['left', 'right'];
  return [{ y }, ...xs.map((x) => ({ x })), ...xs.map((x) => ({ x, y }))];
}

export function resizeFloatingChat(
  start: FloatingChatSize,
  anchor: FloatingChatAnchor,
  handle: FloatingChatResizeHandle,
  dx: number,
  dy: number,
  area: FloatingChatRect,
): FloatingChatSize {
  const sides = anchor.horizontal === 'center' ? 2 : 1;
  const growX = handle.x === undefined ? 0 : (handle.x === 'right' ? dx : -dx) * sides;
  const growY = handle.y === undefined ? 0 : handle.y === 'bottom' ? dy : -dy;
  return clampFloatingChatSize({ width: start.width + growX, height: start.height + growY }, area);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function finitePositive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function parseFloatingChatLayout(raw: unknown): FloatingChatLayout {
  if (!isRecord(raw)) return FLOATING_CHAT_DEFAULT;
  const anchor = isRecord(raw.anchor) ? raw.anchor : {};
  const size = isRecord(raw.size) ? raw.size : {};
  return {
    state: STATES.find((s) => s === raw.state) ?? FLOATING_CHAT_DEFAULT.state,
    minimized: raw.minimized === true,
    anchor: {
      vertical: VERTICALS.find((v) => v === anchor.vertical) ?? FLOATING_CHAT_DEFAULT.anchor.vertical,
      horizontal: HORIZONTALS.find((h) => h === anchor.horizontal) ?? FLOATING_CHAT_DEFAULT.anchor.horizontal,
    },
    size: {
      width: finitePositive(size.width) ?? FLOATING_CHAT_DEFAULT.size.width,
      height: finitePositive(size.height) ?? FLOATING_CHAT_DEFAULT.size.height,
    },
  };
}

export function floatingChatRectOrigin(rect: FloatingChatRect, areaHeight: number, horizontal: FloatingChatHorizontal): string {
  const vertical: FloatingChatVertical = rect.top + rect.height / 2 > areaHeight / 2 ? 'bottom' : 'top';
  return `${vertical} ${horizontal}`;
}
