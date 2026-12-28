import { ensureExtras, layoutSymbol, type ScrollView } from "../src/dom/element.ts";

/**
 * Has the view neither draw scroll bars nor keep room for them, as the one that stands for a scroll view of components
 * that are not elements, whose bars the screen draws. All of it shows content then. `hidden` false brings them back.
 */
export function withoutScrollbars<View extends ScrollView>(view: View, hidden = true): View {
	ensureExtras(view[layoutSymbol]).hideScrollbar = hidden;
	return view;
}
