import { installAnimationFrameGlobals } from "../animation-frame.ts";

installAnimationFrameGlobals();

export { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "./ansi-component-element.ts";
export { spansFromAnsi } from "./ansi-style.ts";
export {
	type AlphaColor,
	colorMix,
	type MixColor,
	type StyleColor,
	Theme,
	type ThemeColor,
	themeColor,
	withAlpha,
} from "./color.ts";
export { Dialog, type DialogEventMap, type DialogStyle } from "./dialog.ts";
export { renderElementToAnsiLines, TuiDocument, type TuiDocumentEventMap } from "./document.ts";
export {
	type BlockChild,
	Box,
	type BoxStyle,
	type CharStyle,
	type Cursor,
	Element,
	type FlexItemStyle,
	type PointerEvents,
	type Rect,
	type ScrollLogicalPosition,
	type ScrollStyle,
	ScrollView,
	type SpanStyle,
	type TextBlockStyle,
	type UserSelect,
} from "./element.ts";
export {
	type CancelReason,
	type ElementEventMap,
	eventMap,
	type ListenedEvent,
	type ListenerOptions,
	type PointerButton,
	TuiCancelEvent,
	TuiCustomEvent,
	type TuiCustomEventInit,
	TuiEvent,
	type TuiEventInit,
	TuiFocusEvent,
	TuiKeyboardEvent,
	TuiPasteEvent,
	TuiPointerEvent,
	TuiWheelEvent,
} from "./events.ts";
export { Image } from "./image.ts";
export { setLegacyUserSelect } from "./legacy-bridge.ts";
export { type Placement, Popover, type PopoverEventMap, type PopoverStyle, type VirtualAnchor } from "./popover.ts";
export { ResizeObserver, type ResizeObserverCallback, type ResizeObserverEntry } from "./resize-observer.ts";
export { Span, TextBlock } from "./text.ts";
export {
	Input,
	type OpaqueRange,
	TextArea,
	type TextAreaMark,
	type TextAreaMarkInit,
	TextControl,
	type TextControlEventMap,
	type TextControlStyle,
} from "./text-control.ts";
