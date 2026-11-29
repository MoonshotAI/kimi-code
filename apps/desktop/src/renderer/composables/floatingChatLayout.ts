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

export interface FloatingChatOffset {
  x: number;
  y: number;
}

export interface FloatingChatLayout {
  state: FloatingChatState;
  minimized: boolean;
  anchor: FloatingChatAnchor;
  offset: FloatingChatOffset;
  size: FloatingChatSize;
}

export const FLOATING_CHAT_MARGIN = 16;
export const FLOATING_CHAT_MIN: FloatingChatSize = { width: 320, height: 280 };
export const FLOATING_CHAT_DEFAULT: FloatingChatLayout = {
  state: 'open',
  minimized: false,
  anchor: { vertical: 'bottom', horizontal: 'right' },
  offset: { x: 0, y: 0 },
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
  offset = 0,
): number {
  const min = area.left + FLOATING_CHAT_MARGIN;
  const max = Math.max(min, area.left + area.width - FLOATING_CHAT_MARGIN - width);
  const left = horizontal === 'left'
    ? min + offset
    : horizontal === 'right'
      ? max - offset
      : Math.round(area.left + (area.width - width) / 2) + offset;
  return Math.min(max, Math.max(min, left));
}

export function floatingChatAnchorTop(
  vertical: FloatingChatVertical,
  height: number,
  area: FloatingChatRect,
  offset = 0,
): number {
  const min = area.top + FLOATING_CHAT_MARGIN;
  const max = Math.max(min, area.top + area.height - FLOATING_CHAT_MARGIN - height);
  return Math.min(max, Math.max(min, vertical === 'bottom' ? max - offset : min + offset));
}

export function floatingChatAnchorRect(
  anchor: FloatingChatAnchor,
  size: FloatingChatSize,
  area: FloatingChatRect,
  offset: FloatingChatOffset = { x: 0, y: 0 },
): FloatingChatRect {
  const fitted = clampFloatingChatSize(size, area);
  return {
    left: floatingChatAnchorLeft(anchor.horizontal, fitted.width, area, offset.x),
    top: floatingChatAnchorTop(anchor.vertical, fitted.height, area, offset.y),
    width: fitted.width,
    height: fitted.height,
  };
}

function travelFraction(position: number, start: number, extent: number, size: number): number | null {
  const travel = extent - size;
  return travel < 1 ? null : (position - start) / travel;
}

export function floatingChatDropPlacement(
  rect: FloatingChatRect,
  pointer: { x: number; y: number },
  area: FloatingChatRect,
): { anchor: FloatingChatAnchor; offset: FloatingChatOffset } {
  const byPointer = nearestFloatingChatAnchor(pointer, area);
  const x = travelFraction(rect.left, area.left, area.width, rect.width);
  const y = travelFraction(rect.top, area.top, area.height, rect.height);
  const anchor: FloatingChatAnchor = {
    vertical: y === null ? byPointer.vertical : y > 0.5 ? 'bottom' : 'top',
    horizontal: x === null ? byPointer.horizontal : x < 1 / 3 ? 'left' : x > 2 / 3 ? 'right' : 'center',
  };
  const base = floatingChatAnchorRect(anchor, rect, area);
  const dx = Math.round(rect.left - base.left);
  const dy = Math.round(rect.top - base.top);
  return {
    anchor,
    offset: {
      x: anchor.horizontal === 'center' ? dx : Math.max(0, anchor.horizontal === 'right' ? -dx : dx),
      y: Math.max(0, anchor.vertical === 'bottom' ? -dy : dy),
    },
  };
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

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function finitePositive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function parseFloatingChatLayout(raw: unknown): FloatingChatLayout {
  if (!isRecord(raw)) return FLOATING_CHAT_DEFAULT;
  const anchor = isRecord(raw.anchor) ? raw.anchor : {};
  const offset = isRecord(raw.offset) ? raw.offset : {};
  const size = isRecord(raw.size) ? raw.size : {};
  return {
    state: STATES.find((s) => s === raw.state) ?? FLOATING_CHAT_DEFAULT.state,
    minimized: raw.minimized === true,
    anchor: {
      vertical: VERTICALS.find((v) => v === anchor.vertical) ?? FLOATING_CHAT_DEFAULT.anchor.vertical,
      horizontal: HORIZONTALS.find((h) => h === anchor.horizontal) ?? FLOATING_CHAT_DEFAULT.anchor.horizontal,
    },
    offset: { x: finite(offset.x) ?? 0, y: finite(offset.y) ?? 0 },
    size: {
      width: finitePositive(size.width) ?? FLOATING_CHAT_DEFAULT.size.width,
      height: finitePositive(size.height) ?? FLOATING_CHAT_DEFAULT.size.height,
    },
  };
}
