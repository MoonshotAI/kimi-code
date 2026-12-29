import { Marked, type Token, Tokenizer, type TokenizerExtension, type Tokens, type TokensList } from "marked";
import markedCjkFriendly from "marked-cjk-friendly";
import { AnsiComponentElement, DOM_ELEMENT, type DomComponent } from "../dom/ansi-component-element.ts";
import { charStyleFromAnsi } from "../dom/ansi-style.ts";
import { Box, type Element, ensureExtras, invalidateLayout, layoutSymbol } from "../dom/element.ts";
import { TextBlock } from "../dom/text.ts";
import { renderLatex } from "../latex.ts";
import { getCapabilities, hyperlink, isImageLine } from "../terminal-image.ts";
import { applyBackgroundToLine, cjkPunctuationRegex, flattenLines, visibleWidth, wrapTextWithAnsi } from "../utils.ts";
import {
	AnsiRule,
	BlankRows,
	CodeBlockElement,
	inlineNodesOf,
	keepElements,
	linesElement,
	MarkdownQuote,
	MarkdownTable,
	setChildren,
	WidthSwitch,
} from "./markdown-elements.ts";

const STRICT_STRIKETHROUGH_REGEX = /^(~~)(?=[^\s~])((?:\\.|[^\\])*?(?:\\.|[^\s~\\]))\1(?=[^~]|$)/;

const FULLWIDTH_LEFT_PAREN = 0xff08; // （
const FULLWIDTH_RIGHT_PAREN = 0xff09; // ）
const CJK_URL_TERMINATOR_REGEX =
	/[\u3000-\u303f\uff01-\uff07\uff0a-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65\u2013\u2014\u2018\u2019\u201c\u201d\u2026]/;

/**
 * Index at which to cut a bare URL autolink, or -1 to keep it whole. Non-paren
 * CJK punctuation terminates the URL outside of full-width parens; full-width
 * parens only terminate it when unbalanced, matching GFM's ASCII-paren rule.
 */
function findCjkUrlBoundary(match: string): number {
	let parenDepth = 0;
	let unmatchedOpen = -1;
	for (let i = 0; i < match.length; i++) {
		const code = match.charCodeAt(i);
		if (code === FULLWIDTH_LEFT_PAREN) {
			parenDepth++;
			if (unmatchedOpen === -1) {
				unmatchedOpen = i;
			}
		} else if (code === FULLWIDTH_RIGHT_PAREN) {
			if (parenDepth === 0) {
				return i;
			}
			parenDepth--;
			if (parenDepth === 0) {
				unmatchedOpen = -1;
			}
		} else if (parenDepth === 0 && (CJK_URL_TERMINATOR_REGEX.test(match[i]!) || cjkPunctuationRegex.test(match[i]!))) {
			return i;
		}
	}
	return parenDepth > 0 ? unmatchedOpen : -1;
}

class MarkdownTokenizer extends Tokenizer {
	override url(src: string): Tokens.Link | undefined {
		const token = super.url(src);
		if (!token) return undefined;

		// Bare URLs stop at CJK punctuation (keeping balanced full-width parens);
		// explicit links and angle autolinks use separate tokenizers and can still
		// contain these characters.
		const boundary = findCjkUrlBoundary(token.raw);
		return boundary < 0 ? token : super.url(token.raw.slice(0, boundary));
	}

	override del(src: string): Tokens.Del | undefined {
		const match = STRICT_STRIKETHROUGH_REGEX.exec(src);
		if (!match) {
			return undefined;
		}

		const text = match[2]!;
		return {
			type: "del",
			raw: match[0],
			text,
			tokens: this.lexer.inlineTokens(text),
		};
	}
}

interface LatexToken extends Tokens.Generic {
	type: "latex" | "latexBlock";
	text: string;
	pending?: boolean;
}

function isEscaped(source: string, index: number): boolean {
	let backslashes = 0;
	for (let position = index - 1; position >= 0 && source[position] === "\\"; position--) {
		backslashes++;
	}
	return backslashes % 2 === 1;
}

function findClosingDelimiter(source: string, closing: string, start: number): number {
	let index = source.indexOf(closing, start);
	while (index >= 0 && isEscaped(source, index)) {
		index = source.indexOf(closing, index + closing.length);
	}
	return index;
}

function looksLikePendingDollarMath(source: string): boolean {
	return /\\[A-Za-z]+|[_^=+*/<>()[\]|±≤≥≠≈∈→⇒∞∫∑√-]/.test(source);
}

function tokenizeInlineLatex(source: string): LatexToken | undefined {
	let opening = "";
	let closing = "";
	if (source.startsWith("$$")) {
		opening = "$$";
		closing = "$$";
	} else if (source.startsWith("\\(")) {
		opening = "\\(";
		closing = "\\)";
	} else if (source.startsWith("\\[")) {
		opening = "\\[";
		closing = "\\]";
	} else if (source.startsWith("$") && !/^\$\s/.test(source)) {
		opening = "$";
		closing = "$";
	} else {
		return undefined;
	}

	const closingIndex = findClosingDelimiter(source, closing, opening.length);
	if (
		closingIndex >= 0 &&
		opening === "$" &&
		(/\s$/.test(source.slice(opening.length, closingIndex)) ||
			/^\d/.test(source.slice(closingIndex + 1)) ||
			(/^[A-Z_][A-Z0-9_]*(?:[^A-Za-z0-9_\s])?$/.test(source.slice(opening.length, closingIndex)) &&
				/^[A-Za-z_][A-Za-z0-9_]*/.test(source.slice(closingIndex + 1))) ||
			source.slice(opening.length, closingIndex).includes("`"))
	) {
		return undefined;
	}

	if (closingIndex < 0) {
		const pendingSource = source.slice(opening.length);
		// A closed dollar formula cannot span lines, and "$" before a digit is usually currency: neither can
		// be a formula still streaming, so leave the rest of the paragraph to Markdown.
		if (
			opening.startsWith("\\") ||
			(!/^\d/.test(pendingSource) && !pendingSource.includes("\n") && looksLikePendingDollarMath(pendingSource))
		) {
			return { type: "latex", raw: source, text: pendingSource, pending: true };
		}
		return undefined;
	}

	const text = source.slice(opening.length, closingIndex);
	if (!text || text.includes("\n")) {
		return undefined;
	}

	const raw = source.slice(0, closingIndex + closing.length);
	return { type: "latex", raw, text };
}

const TABLE_DELIMITER_ROW_REGEX = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

// A GFM table starts with a header row followed by a delimiter row such as "|---|---|" or "| --- |".
// The header needs a "|" only when the delimiter has none: a pipe-free delimiter without a pipe in the
// header is a thematic break, not a table.
function containsTableStart(source: string): boolean {
	const lines = source.split("\n");
	for (let index = 0; index < lines.length - 1; index++) {
		const delimiterRow = lines[index + 1]!;
		if ((delimiterRow.includes("|") || lines[index]!.includes("|")) && TABLE_DELIMITER_ROW_REGEX.test(delimiterRow)) {
			return true;
		}
	}
	return false;
}

function tokenizeBlockLatex(source: string): LatexToken | undefined {
	// Display math never spans a table. Without this check, an unclosed "$$" or "\[" pairs with a later
	// opener or stays pending, swallowing the table. See https://github.com/earendil-works/pi/issues/11159.
	const dollarMatch = /^ {0,3}\$\$[ \t]*(?:\n)?([\s\S]*?)\$\$[ \t]*(?:\n|$)/.exec(source);
	if (dollarMatch?.[1] && !containsTableStart(dollarMatch[1])) {
		return { type: "latexBlock", raw: dollarMatch[0], text: dollarMatch[1].trim() };
	}

	const bracketMatch = /^ {0,3}\\\[[ \t]*(?:\n)?([\s\S]*?)\\\][ \t]*(?:\n|$)/.exec(source);
	if (bracketMatch?.[1] && !containsTableStart(bracketMatch[1])) {
		return { type: "latexBlock", raw: bracketMatch[0], text: bracketMatch[1].trim() };
	}

	const pendingBracket = /^ {0,3}\\\[[ \t]*(?:\n)?([\s\S]*)$/.exec(source);
	if (pendingBracket?.[1] && !containsTableStart(pendingBracket[1])) {
		return { type: "latexBlock", raw: pendingBracket[0], text: pendingBracket[1], pending: true };
	}
	const pendingDollar = /^ {0,3}\$\$[ \t]*(?:\n)?([\s\S]*)$/.exec(source);
	if (pendingDollar?.[1] && looksLikePendingDollarMath(pendingDollar[1]) && !containsTableStart(pendingDollar[1])) {
		return { type: "latexBlock", raw: pendingDollar[0], text: pendingDollar[1], pending: true };
	}
	return undefined;
}

const LATEX_MARKDOWN_EXTENSIONS: readonly TokenizerExtension[] = [
	{
		name: "latexBlock",
		level: "block",
		start(source) {
			const match = /(?:^|\n) {0,3}(?:\$\$|\\\[)/.exec(source);
			return match ? match.index + (match[0].startsWith("\n") ? 1 : 0) : undefined;
		},
		tokenizer: tokenizeBlockLatex,
	},
	{
		name: "latex",
		level: "inline",
		start(source) {
			const indices = [source.indexOf("$"), source.indexOf("\\("), source.indexOf("\\[")].filter(
				(index) => index >= 0,
			);
			return indices.length > 0 ? Math.min(...indices) : undefined;
		},
		tokenizer: tokenizeInlineLatex,
	},
];

function trimPartialClosingFences(tokens: readonly Token[]): void {
	const token = tokens[tokens.length - 1];
	if (token?.type === "list") {
		trimPartialClosingFences(token.items[token.items.length - 1]?.tokens ?? []);
		return;
	}
	if (token?.type === "blockquote") {
		trimPartialClosingFences(token.tokens ?? []);
		return;
	}
	if (token?.type !== "code") {
		return;
	}

	// Trim streamed partial closing fences so code blocks do not shrink/flicker
	// when the final fence character arrives. See https://github.com/earendil-works/pi/issues/5825.
	const marker = /^(`{3,}|~{3,})/.exec(token.raw)?.[1];
	const lastLine = token.raw.split("\n").pop();
	if (!marker || !lastLine || lastLine.length >= marker.length || lastLine !== marker[0]?.repeat(lastLine.length)) {
		return;
	}

	token.text = token.text.slice(0, -lastLine.length).replace(/\n$/, "");
}

// An unclosed comment runs to the end of an HTML block, as in CommonMark, so streamed comments stay hidden.
const HTML_COMMENT_REGEX = /<!--[\s\S]*?(?:-->|$)/g;

function stripHtmlComments(html: string): string {
	return html.replace(HTML_COMMENT_REGEX, "");
}

/**
 * Remove block HTML tokens that hold only comments, so they render no line. A removed comment between two blank
 * lines, or at the start or end, also drops a blank line, so it leaves no extra gap.
 * See https://github.com/earendil-works/pi/issues/11710.
 */
function removeHtmlCommentBlocks(tokens: Token[]): void {
	for (let i = tokens.length - 1; i >= 0; i--) {
		const token = tokens[i]!;
		if (token.type === "list") {
			for (const item of token.items) removeHtmlCommentBlocks(item.tokens);
		} else if (token.type === "blockquote") {
			removeHtmlCommentBlocks(token.tokens ?? []);
		} else if (token.type === "html" && stripHtmlComments(token.raw).trim() === "") {
			tokens.splice(i, 1);
			if (tokens[i]?.type === "space" && (i === 0 || tokens[i - 1]?.type === "space")) {
				tokens.splice(i, 1);
			} else if (i === tokens.length && tokens[i - 1]?.type === "space") {
				tokens.splice(--i, 1);
			}
		}
	}
}

/** The indent of each level of a nested list, from the left edge of the outermost list. */
const LIST_INDENT = "    ";

/** Whether a blank line follows a block of `type` when a block of `nextType` comes next. */
function blankLineAfter(type: string, nextType: string | undefined): boolean {
	if (nextType === undefined || nextType === "space") return false;
	switch (type) {
		case "paragraph":
			return nextType !== "list";
		case "heading":
		case "latexBlock":
		case "code":
		case "table":
		case "blockquote":
		case "hr":
			return true;
		default:
			return false;
	}
}

function isEmptyBox(element: Element): boolean {
	return element instanceof Box && element.children.length === 0;
}

/**
 * Narrowest width that fits a table of `columns` columns, one cell column each plus the borders: "│ " + (n-1) *
 * " │ " + " │" = 3n + 1.
 */
function minTableWidth(columns: number): number {
	return 4 * columns + 1;
}

/**
 * Get the visible width of the longest word in a string.
 */
function getLongestWordWidth(text: string, maxWidth?: number): number {
	const words = text.split(/\s+/).filter((word) => word.length > 0);
	let longest = 0;
	for (const word of words) {
		longest = Math.max(longest, visibleWidth(word));
	}
	if (maxWidth === undefined) {
		return longest;
	}
	return Math.min(longest, maxWidth);
}

/** What the columns of a table need, measured from the rendered text of its cells. */
interface TableColumns {
	readonly count: number;
	/** What each column needs without constraints. */
	readonly naturalWidths: readonly number[];
	readonly minWordWidths: readonly number[];
}

/** `rows` holds the rendered text of each cell, the header row first. */
function measureTableColumns(rows: readonly (readonly string[])[], count: number): TableColumns {
	const maxUnbrokenWordWidth = 30;
	const naturalWidths: number[] = [];
	const minWordWidths: number[] = [];
	for (const row of rows) {
		for (let i = 0; i < row.length; i++) {
			naturalWidths[i] = Math.max(naturalWidths[i] || 0, visibleWidth(row[i]!));
			minWordWidths[i] = Math.max(minWordWidths[i] || 1, getLongestWordWidth(row[i]!, maxUnbrokenWordWidth));
		}
	}
	return { count, naturalWidths, minWordWidths };
}

/** Width of each column of a table laid out at `availableWidth`, which is at least minTableWidth(). */
function allocateTableColumns(columns: TableColumns, availableWidth: number): number[] {
	const { count: numCols, naturalWidths, minWordWidths } = columns;
	const borderOverhead = 3 * numCols + 1;
	const availableForCells = availableWidth - borderOverhead;
	let minColumnWidths = minWordWidths;
	let minCellsWidth = minColumnWidths.reduce((a, b) => a + b, 0);

	if (minCellsWidth > availableForCells) {
		const widths: number[] = new Array(numCols).fill(1);
		const remaining = availableForCells - numCols;

		if (remaining > 0) {
			const totalWeight = minWordWidths.reduce((total, width) => total + Math.max(0, width - 1), 0);
			const growth = minWordWidths.map((width) => {
				const weight = Math.max(0, width - 1);
				return totalWeight > 0 ? Math.floor((weight / totalWeight) * remaining) : 0;
			});

			for (let i = 0; i < numCols; i++) {
				widths[i]! += growth[i] ?? 0;
			}

			const allocated = growth.reduce((total, width) => total + width, 0);
			let leftover = remaining - allocated;
			for (let i = 0; leftover > 0 && i < numCols; i++) {
				widths[i]!++;
				leftover--;
			}
		}

		minColumnWidths = widths;
		minCellsWidth = minColumnWidths.reduce((a, b) => a + b, 0);
	}

	// Calculate column widths that fit within available width
	const totalNaturalWidth = naturalWidths.reduce((a, b) => a + b, 0) + borderOverhead;
	if (totalNaturalWidth <= availableWidth) {
		// Everything fits naturally
		return naturalWidths.map((width, index) => Math.max(width, minColumnWidths[index]!));
	}

	// Need to shrink columns to fit
	const totalGrowPotential = naturalWidths.reduce((total, width, index) => {
		return total + Math.max(0, width - minColumnWidths[index]!);
	}, 0);
	const extraWidth = Math.max(0, availableForCells - minCellsWidth);
	const columnWidths = minColumnWidths.map((minWidth, index) => {
		const naturalWidth = naturalWidths[index]!;
		const minWidthDelta = Math.max(0, naturalWidth - minWidth);
		let grow = 0;
		if (totalGrowPotential > 0) {
			grow = Math.floor((minWidthDelta / totalGrowPotential) * extraWidth);
		}
		return minWidth + grow;
	});

	// Adjust for rounding errors - distribute remaining space
	const allocated = columnWidths.reduce((a, b) => a + b, 0);
	let remaining = availableForCells - allocated;
	while (remaining > 0) {
		let grew = false;
		for (let i = 0; i < numCols && remaining > 0; i++) {
			if (columnWidths[i]! < naturalWidths[i]!) {
				columnWidths[i]!++;
				remaining--;
				grew = true;
			}
		}
		if (!grew) {
			break;
		}
	}
	return columnWidths;
}

const markdownParser = new Marked();
markdownParser.setOptions({
	tokenizer: new MarkdownTokenizer(),
});
markdownParser.use({
	tokenizer: { emStrong: markedCjkFriendly().tokenizer?.emStrong },
	extensions: [...LATEX_MARKDOWN_EXTENSIONS],
});

/**
 * Default text styling for markdown content.
 * Applied to all text unless overridden by markdown formatting.
 */
export interface DefaultTextStyle {
	/** Foreground color function */
	color?: (text: string) => string;
	/** Background color function */
	bgColor?: (text: string) => string;
	/** Bold text */
	bold?: boolean;
	/** Italic text */
	italic?: boolean;
	/** Strikethrough text */
	strikethrough?: boolean;
	/** Underline text */
	underline?: boolean;
}

/**
 * Theme functions for markdown elements.
 * Each function takes text and returns styled text with ANSI codes.
 */
export interface MarkdownTheme {
	heading: (text: string) => string;
	link: (text: string) => string;
	linkUrl: (text: string) => string;
	code: (text: string) => string;
	codeBlock: (text: string) => string;
	codeBlockBorder: (text: string) => string;
	quote: (text: string) => string;
	quoteBorder: (text: string) => string;
	hr: (text: string) => string;
	listBullet: (text: string) => string;
	/** Structural bold wrapper — used by headings and inline style contexts to
	 * carry the SGR bold code, and by the "strong" span path when `strong` is
	 * not provided. Callers wrapping other themed elements (e.g. `heading`)
	 * around this expect it to *not* pin a foreground colour, so the outer
	 * wrapper's fg can win. Use `strong` for emphasised text spans. */
	bold: (text: string) => string;
	/** Optional emphasised-text handler for markdown `**strong**` spans. When
	 * absent, the renderer falls back to `bold`. Separating the two lets a
	 * theme give strong spans a distinct colour (e.g. `textStrong`) without
	 * bleeding that colour into headings, which compose `bold` inside
	 * `heading` and would otherwise inherit the strong fg. */
	strong?: (text: string) => string;
	italic: (text: string) => string;
	strikethrough: (text: string) => string;
	underline: (text: string) => string;
	/** Highlighted lines of a code block. A Markdown component reuses the result for the same code until invalidate(). */
	highlightCode?: (code: string, lang?: string) => string[];
	/** Prefix applied to each rendered code block line (default: "  ") */
	codeBlockIndent?: string;
}

export interface MarkdownOptions {
	/** Preserve source list markers instead of normalizing them. */
	preserveOrderedListMarkers?: boolean;
	/** Preserve source backslash escapes instead of normalizing escaped punctuation. */
	preserveBackslashEscapes?: boolean;
	/** Transform source Markdown before parsing, with the exact width available for content. */
	transform?: (markdown: string, availableWidth: number) => string;
	/** Render supported LaTeX math expressions as Unicode text (default: true). */
	renderLatex?: boolean;
}

interface InlineStyleContext {
	applyText: (text: string) => string;
	stylePrefix: string;
}

interface HighlightedCode {
	highlightedCode?: Map<string, string[]>;
}

/** A top-level block of the last render, keyed by its source, reused by the next render. */
interface RenderedBlock extends HighlightedCode {
	/** Width and type of the following block (which decides the spacing) that the lines were rendered for. */
	width: number;
	nextTokenType: string | undefined;
	lines: string[];
}

/** Where a block's elements go: inside the inline style around them, and inside quotes that style each line. */
interface ElementContext {
	readonly styleContext?: InlineStyleContext;
	/** Styles a rendered line the way the quotes around the block style it. */
	readonly lineStyle: (line: string) => string;
}

const TOP_LEVEL: ElementContext = { lineStyle: (line) => line };

interface BlockElements extends HighlightedCode {
	readonly raw: string;
	readonly type: string;
	readonly element: Element;
	/** The blank row after the block, made the first time the block needs one. */
	blank?: BlankRows;
}

export class Markdown implements DomComponent {
	private text: string;
	private paddingX: number; // Left/right padding
	private paddingY: number; // Top/bottom padding
	private defaultTextStyle?: DefaultTextStyle;
	private theme: MarkdownTheme;
	private options: MarkdownOptions;
	private defaultStylePrefix?: string;

	// Cache for rendered output
	private cachedText?: string;
	private cachedWidth?: number;
	private cachedLines?: string[];
	// Parsed tokens depend only on the source, so they survive theme and width invalidation. Held weakly: a token tree is
	// about ten times the size of its source, and every message of a long transcript keeps a Markdown component. The
	// tokens survive a burst of re-renders, such as a theme preview, and are collected afterwards.
	private cachedTokens?: WeakRef<{ source: string; tokens: TokensList }>;
	// The last render's top-level blocks. While a message streams only its last block changes, so a render styles and
	// wraps only that block. Each render keeps only the blocks it used, which drops a streamed block's earlier versions.
	// Held weakly like the tokens: the blocks repeat the source in their keys and the code in their highlighting, and
	// only a burst of renders, such as streaming or a resize, needs them.
	private blocks?: WeakRef<Map<string, RenderedBlock>>;
	private highlightingBlock?: HighlightedCode;
	// The element tree, made on first use. A transform depends on the width and a background fills whole rows, which
	// elements do not model, so with either the tree shows the rendered lines instead.
	private elementRoot?: Box;
	private readonly elementsShowLines: boolean;
	// The text and top-level blocks the element tree shows; the blocks are undefined until built.
	private elementText?: string;
	private elementBlocks?: BlockElements[];
	// Set by invalidate(): the next update shows every block again, in the elements it has, rather than reuse it as is.
	private restyleElements = false;

	constructor(
		text: string,
		paddingX: number,
		paddingY: number,
		theme: MarkdownTheme,
		defaultTextStyle?: DefaultTextStyle,
		options?: MarkdownOptions,
	) {
		this.text = text;
		this.paddingX = paddingX;
		this.paddingY = paddingY;
		this.theme = theme;
		this.defaultTextStyle = defaultTextStyle;
		this.options = options ? { ...options } : {};
		this.elementsShowLines = Boolean(this.options.transform || defaultTextStyle?.bgColor);
	}

	setText(text: string): void {
		this.text = text;
		this.clearRenderCache();
	}

	/** Shows the text in `theme` from the next render on, in the elements it shows it in now where they can take it. */
	setTheme(theme: MarkdownTheme): void {
		this.theme = theme;
		this.invalidate();
	}

	invalidate(): void {
		this.clearRenderCache();
		// The theme may have changed, which changes every styled line and the default style's prefix, and the code the
		// element tree highlighted.
		this.blocks = undefined;
		this.defaultStylePrefix = undefined;
		this.elementText = undefined;
		this.restyleElements = true;
		for (const block of this.elementBlocks ?? []) block.highlightedCode = undefined;
	}

	private clearRenderCache(): void {
		this.cachedText = undefined;
		this.cachedWidth = undefined;
		this.cachedLines = undefined;
	}

	render(width: number): readonly string[] {
		// Check cache
		if (this.cachedLines && this.cachedText === this.text && this.cachedWidth === width) {
			return this.cachedLines;
		}

		// Calculate available width for content (subtract horizontal padding)
		const contentWidth = Math.max(1, width - this.paddingX * 2);
		const text = this.options.transform?.(this.text, contentWidth) ?? this.text;

		// Don't render anything if there's no actual text
		if (!text || text.trim() === "") {
			this.blocks = undefined;
			const result: string[] = [];
			// Update cache
			this.cachedText = this.text;
			this.cachedWidth = width;
			this.cachedLines = result;
			return result;
		}

		// Replace tabs with 3 spaces for consistent rendering
		const normalizedText = text.replace(/\t/g, "   ");

		const tokens = this.tokensOf(normalizedText);

		// A reference link resolves through a definition anywhere in the text, so blocks with the same source can render
		// differently; such texts are rare in practice and render without reusing blocks.
		const reuseBlocks = Object.keys(tokens.links).length === 0;
		const previousBlocks = this.blocks?.deref();
		const blocks = new Map<string, RenderedBlock>();
		this.blocks = new WeakRef(blocks);
		let elementCode: Map<string, Map<string, string[]> | undefined> | undefined;
		const contentLines: string[] = [];
		for (let i = 0; i < tokens.length; i++) {
			const token = tokens[i]!;
			const nextTokenType = tokens[i + 1]?.type;
			const reused = reuseBlocks ? (blocks.get(token.raw) ?? previousBlocks?.get(token.raw)) : undefined;
			const block = reused ?? {
				width: -1,
				nextTokenType,
				lines: [],
				highlightedCode: (elementCode ??= this.elementHighlightedCode()).get(token.raw),
			};
			if (block.width !== width || block.nextTokenType !== nextTokenType) {
				this.renderBlock(block, token, nextTokenType, width, contentWidth);
			}
			if (reuseBlocks) blocks.set(token.raw, block);
			for (const line of block.lines) {
				contentLines.push(line);
			}
		}

		// Add top/bottom padding (empty lines)
		const bgFn = this.defaultTextStyle?.bgColor;
		const emptyLine = " ".repeat(Math.max(0, width));
		const emptyLines: string[] = [];
		for (let i = 0; i < this.paddingY; i++) {
			const line = bgFn ? applyBackgroundToLine(emptyLine, width, bgFn) : emptyLine;
			emptyLines.push(line);
		}
		flattenLines(emptyLines);

		// Combine top padding, content, and bottom padding
		const result = emptyLines.concat(contentLines, emptyLines);

		// Update cache
		this.cachedText = this.text;
		this.cachedWidth = width;
		this.cachedLines = result;

		return result.length > 0 ? result : [""];
	}

	/**
	 * The element tree that shows the text, brought up to date with the text each time it is read. A top-level block
	 * whose source is unchanged keeps its elements, and the last block takes its new text in place while it keeps its
	 * type, so streaming lays out only what was appended.
	 */
	[DOM_ELEMENT](): Box {
		if (!this.elementRoot) {
			this.elementRoot = new Box();
			if (this.elementsShowLines) {
				this.elementRoot.append(new AnsiComponentElement(this));
			} else {
				this.elementRoot.style.paddingLeft = this.paddingX;
				this.elementRoot.style.paddingRight = this.paddingX;
			}
		}
		if (!this.elementsShowLines && (this.elementText !== this.text || !this.elementBlocks)) {
			this.updateElements(this.elementRoot);
		}
		return this.elementRoot;
	}

	private updateElements(root: Box): void {
		const text = this.text;
		const hasText = text.trim() !== "";
		const tokens = hasText ? this.tokensOf(text.replace(/\t/g, "   ")) : [];
		const reuse = !this.restyleElements && (!hasText || Object.keys((tokens as TokensList).links).length === 0);
		const blocks = this.blockElementsOf(tokens, reuse);
		const children: Element[] = [];
		for (const [index, block] of blocks.entries()) {
			children.push(block.element);
			if (blankLineAfter(block.type, tokens[index + 1]?.type)) children.push((block.blank ??= new BlankRows(1)));
		}
		// render() returns one blank row when the text has no blocks, such as a lone HTML comment.
		if (hasText && children.length === 0) children.push(new BlankRows(1));
		// Written past the style, which would ask the document for the frame this tree is already being built for.
		const padding = root[layoutSymbol].style;
		const paddingY = hasText ? this.paddingY : 0;
		if (padding.paddingTop !== paddingY) {
			padding.paddingTop = paddingY;
			padding.paddingBottom = paddingY;
			root[layoutSymbol].firstDirtyChild = 0;
			invalidateLayout(root);
		}
		setChildren(root, children);
		this.elementText = text;
		this.elementBlocks = blocks;
		this.restyleElements = false;
	}

	/**
	 * The top-level blocks of the text. Each keeps the elements of a block with the same source from the last update,
	 * when reference links do not make the same source render differently, or else shows its new version in the
	 * elements of the block it replaces, keeping those of the same kind, or else in new ones.
	 */
	private blockElementsOf(tokens: readonly Token[], reuse: boolean): BlockElements[] {
		const previous = this.elementBlocks ?? [];
		const unused = new Map<string, BlockElements[]>();
		if (reuse) {
			for (const block of previous) {
				const same = unused.get(block.raw);
				if (same) same.push(block);
				else unused.set(block.raw, [block]);
			}
		}
		const reused = tokens.map((token) => unused.get(token.raw)?.shift());
		const taken = new Set(reused);
		return tokens.map((token, index) => {
			const kept = reused[index];
			if (kept) return kept;
			const block = this.newBlockElements(token);
			const replaced = previous[index];
			if (!replaced || taken.has(replaced)) return block;
			return { ...block, element: keepElements(replaced.element, block.element), blank: replaced.blank };
		});
	}

	private newBlockElements(token: Token): BlockElements {
		const code: HighlightedCode = { highlightedCode: this.blocks?.deref()?.get(token.raw)?.highlightedCode };
		const element = isImageLine(token.raw)
			? this.imageElement(token, code)
			: this.withHighlightedCode(code, () => this.blockElement(token, TOP_LEVEL));
		return { raw: token.raw, type: token.type, element, highlightedCode: code.highlightedCode };
	}

	/** The highlighted code the element tree keeps for each top-level block, by the block's source. */
	private elementHighlightedCode(): Map<string, Map<string, string[]> | undefined> {
		return new Map(this.elementBlocks?.map((block) => [block.raw, block.highlightedCode]));
	}

	/**
	 * A block with an image, shown as its rendered lines, since the image is drawn over the rows of those lines. With
	 * horizontal padding the lines start after the padding, where render() starts only the lines without an image.
	 */
	private imageElement(token: Token, code: HighlightedCode): AnsiComponentElement {
		let renderedWidth = -1;
		let lines: readonly string[] = [];
		return new AnsiComponentElement({
			render: (width) => {
				if (width !== renderedWidth) {
					renderedWidth = width;
					lines = this.withHighlightedCode(code, () => this.wrappedLines(token, undefined, width));
				}
				return lines;
			},
			invalidate: () => {},
		});
	}

	/**
	 * The element of a block, without the blank row that may follow it. Lines of text are rendered as render()
	 * renders them, and the element wraps them; the structure around them, which depends on the width, is elements.
	 */
	private blockElement(token: Token, context: ElementContext): Element {
		switch (token.type) {
			case "code": {
				const element = new CodeBlockElement();
				this.updateCode(element, token as Tokens.Code, context);
				return element;
			}
			case "list":
				return this.listElement(token as Tokens.List, 0, context);
			case "table":
				return this.tableElement(token as Tokens.Table, context);
			case "blockquote":
				return this.quoteElement(token as Tokens.Blockquote, context);
			case "latexBlock":
				return this.latexElement(token, context);
			case "hr":
				return new AnsiRule((width) => context.lineStyle(this.renderToken(token, width)[0]!));
			default:
				// The lines of these blocks do not depend on the width.
				return linesElement(this.renderToken(token, 0, undefined, context.styleContext).map(context.lineStyle));
		}
	}

	private updateCode(element: CodeBlockElement, token: Tokens.Code, context: ElementContext): void {
		const indent = this.theme.codeBlockIndent ?? "  ";
		const { lineStyle } = context;
		const lines = this.renderToken(token, 0, undefined, context.styleContext);
		const code = lines
			.slice(1, -1)
			.map((line) => [lineStyle(line.slice(0, indent.length)), lineStyle(line.slice(indent.length))] as const);
		element.update(lineStyle(lines[0]!), code, lineStyle(lines.at(-1)!));
	}

	/**
	 * A column of items, each a row of its marker and a column of its blocks. A nested list sits in its item, under
	 * the marker, so each level is indented by LIST_INDENT from the one around it, as render() indents it.
	 */
	private listElement(token: Tokens.List, depth: number, context: ElementContext, copyIndent = ""): Box {
		const list = new Box();
		if (depth > 0) list.style.paddingLeft = LIST_INDENT.length;
		for (const [index, item] of token.items.entries()) {
			const bullet = this.theme.listBullet(this.listMarker(token, index));
			const normalizedBullet = this.listBulletText(token, index, false);
			const normalizedMarker = normalizedBullet + (item.task ? `[${item.checked ? "x" : " "}] ` : "");
			const markerWidth = visibleWidth(bullet);
			const marker = new TextBlock();
			marker.append(...inlineNodesOf([context.lineStyle(bullet)]));
			marker.style.width = markerWidth;
			marker.style.flexShrink = 0;
			marker.style.userSelect = "none";
			marker.style.pointerEvents = "none";
			const itemBox = new Box();
			let started = false;
			let content: Box | undefined;
			for (const itemToken of item.tokens) {
				if (itemToken.type === "checkbox") continue;
				if (itemToken.type === "list") {
					const childIndent = started ? copyIndent + " ".repeat(normalizedBullet.length) : copyIndent;
					itemBox.append(this.listElement(itemToken as Tokens.List, depth + 1, context, childIndent));
					started = true;
					content = undefined;
					continue;
				}
				if (!content) {
					content = new Box();
					if (started) {
						content.style.paddingLeft = markerWidth;
						itemBox.append(content);
					} else {
						// The marker starts the item only when the item starts with text rather than a nested list.
						ensureExtras(content[layoutSymbol]).copyPrefix = copyIndent + normalizedMarker;
						const row = new Box();
						row.style.flexDirection = "row";
						content.style.flexGrow = 1;
						content.style.flexBasis = 0;
						row.append(marker, content);
						itemBox.append(row);
						started = true;
					}
				}
				content.append(this.blockElement(itemToken, context));
			}
			if (!started) itemBox.append(marker);
			list.append(itemBox);
			if (token.loose && index < token.items.length - 1) list.append(new BlankRows(1));
		}
		return list;
	}

	private quoteElement(token: Tokens.Blockquote, context: ElementContext): Box {
		const quote = this.quoteStyle();
		const inner: ElementContext = {
			styleContext: { applyText: (text: string) => text, stylePrefix: quote.prefix },
			lineStyle: (line) => context.lineStyle(quote.apply(line)),
		};
		const tokens = token.tokens ?? [];
		const children: Element[] = [];
		for (const [index, child] of tokens.entries()) {
			children.push(this.blockElement(child, inner));
			if (blankLineAfter(child.type, tokens[index + 1]?.type)) children.push(new BlankRows(1));
		}
		// Like the rendered quote, end at the last row of text, without blank rows or empty quotes after it.
		while (children.length > 0 && isEmptyBox(children.at(-1)!)) children.pop();
		// An empty quote stays an empty box, so a quote around it leaves it out.
		if (children.length === 0) return new Box();
		const box = new MarkdownQuote(children);
		box.style.borderLeftColor = charStyleFromAnsi(this.theme.quoteBorder).color;
		return box;
	}

	/** The table, or its source when the width cannot fit a column for each cell. */
	private tableElement(token: Tokens.Table, context: ElementContext): WidthSwitch {
		const count = token.header.length;
		const texts = this.tableCellTexts(token, context.styleContext);
		const columns = measureTableColumns(texts, count);
		let widthsAt = -1;
		let widths: number[] | undefined;
		const columnWidths = (width: number): number[] | undefined => {
			if (width !== widthsAt) {
				widthsAt = width;
				widths = width < minTableWidth(count) ? undefined : allocateTableColumns(columns, width);
			}
			return widths;
		};
		const [header = [], ...rows] = texts;
		const cells = [header.map((text) => this.theme.bold(text)), ...rows];
		const table = new MarkdownTable(cells, columnWidths, context.lineStyle);
		return new WidthSwitch([
			[table, minTableWidth(count)],
			[linesElement([context.lineStyle(token.raw)]), 0],
		]);
	}

	/** The rendered formula, or its source when a line of the formula is wider than the width. */
	private latexElement(token: Token, context: ElementContext): Element {
		const linesAt = (width: number) =>
			this.renderToken(token, width, undefined, context.styleContext).map(context.lineStyle);
		const rendered = linesAt(Number.POSITIVE_INFINITY);
		const source = linesAt(0);
		if (rendered.join("\n") === source.join("\n")) return linesElement(source);
		const widest = Math.max(...rendered.map((line) => visibleWidth(line)));
		return new WidthSwitch([
			[linesElement(rendered), widest],
			[linesElement(source), 0],
		]);
	}

	/** Parse markdown to HTML-like tokens. */
	private tokensOf(normalizedText: string): TokensList {
		const cached = this.cachedTokens?.deref();
		if (cached?.source === normalizedText) return cached.tokens;
		const tokens = markdownParser.lexer(normalizedText);
		trimPartialClosingFences(tokens);
		removeHtmlCommentBlocks(tokens);
		this.cachedTokens = new WeakRef({ source: normalizedText, tokens });
		return tokens;
	}

	/** Render one top-level block to output lines: wrapped, with margins, and padded or backgrounded to the width. */
	private renderBlock(
		block: RenderedBlock,
		token: Token,
		nextTokenType: string | undefined,
		width: number,
		contentWidth: number,
	): void {
		const leftMargin = " ".repeat(this.paddingX);
		const rightMargin = " ".repeat(this.paddingX);
		const bgFn = this.defaultTextStyle?.bgColor;
		const lines: string[] = [];
		const blockLines = this.withHighlightedCode(block, () =>
			this.wrappedLines(token, nextTokenType, contentWidth),
		);
		for (const line of blockLines) {
			if (isImageLine(line)) {
				lines.push(line);
				continue;
			}
			const lineWithMargins = leftMargin + line + rightMargin;
			if (bgFn) {
				lines.push(applyBackgroundToLine(lineWithMargins, width, bgFn));
			} else {
				// No background - just pad to width
				const paddingNeeded = Math.max(0, width - visibleWidth(lineWithMargins));
				lines.push(lineWithMargins + " ".repeat(paddingNeeded));
			}
		}
		flattenLines(lines);
		block.lines = lines;
		block.width = width;
		block.nextTokenType = nextTokenType;
	}

	/** A block's lines wrapped to the width, except image lines, which are split at their line breaks instead. */
	private wrappedLines(token: Token, nextTokenType: string | undefined, width: number): string[] {
		// Image lines skip wrapping, so split them here: hard breaks after an image must stay separate rows.
		const tokenLines = this.renderToken(token, width, nextTokenType).flatMap((line) =>
			isImageLine(line) ? line.split("\n") : [line],
		);
		return tokenLines.flatMap((line) => (isImageLine(line) ? [line] : wrapTextWithAnsi(line, width)));
	}

	private withHighlightedCode<T>(block: HighlightedCode, render: () => T): T {
		this.highlightingBlock = block;
		try {
			return render();
		} finally {
			this.highlightingBlock = undefined;
		}
	}

	/**
	 * Apply default text style to a string.
	 * This is the base styling applied to all text content.
	 * NOTE: Background color is NOT applied here - it's applied at the padding stage
	 * to ensure it extends to the full line width.
	 */
	private applyDefaultStyle(text: string): string {
		if (!this.defaultTextStyle) {
			return text;
		}

		let styled = text;

		// Apply foreground color (NOT background - that's applied at padding stage)
		if (this.defaultTextStyle.color) {
			styled = this.defaultTextStyle.color(styled);
		}

		// Apply text decorations using this.theme
		if (this.defaultTextStyle.bold) {
			styled = this.theme.bold(styled);
		}
		if (this.defaultTextStyle.italic) {
			styled = this.theme.italic(styled);
		}
		if (this.defaultTextStyle.strikethrough) {
			styled = this.theme.strikethrough(styled);
		}
		if (this.defaultTextStyle.underline) {
			styled = this.theme.underline(styled);
		}

		return styled;
	}

	private getDefaultStylePrefix(): string {
		if (!this.defaultTextStyle) {
			return "";
		}

		if (this.defaultStylePrefix !== undefined) {
			return this.defaultStylePrefix;
		}

		const sentinel = "\u0000";
		let styled = sentinel;

		if (this.defaultTextStyle.color) {
			styled = this.defaultTextStyle.color(styled);
		}

		if (this.defaultTextStyle.bold) {
			styled = this.theme.bold(styled);
		}
		if (this.defaultTextStyle.italic) {
			styled = this.theme.italic(styled);
		}
		if (this.defaultTextStyle.strikethrough) {
			styled = this.theme.strikethrough(styled);
		}
		if (this.defaultTextStyle.underline) {
			styled = this.theme.underline(styled);
		}

		const sentinelIndex = styled.indexOf(sentinel);
		this.defaultStylePrefix = sentinelIndex >= 0 ? styled.slice(0, sentinelIndex) : "";
		return this.defaultStylePrefix;
	}

	private getStylePrefix(styleFn: (text: string) => string): string {
		const sentinel = "\u0000";
		const styled = styleFn(sentinel);
		const sentinelIndex = styled.indexOf(sentinel);
		return sentinelIndex >= 0 ? styled.slice(0, sentinelIndex) : "";
	}

	private getDefaultInlineStyleContext(): InlineStyleContext {
		return {
			applyText: (text: string) => this.applyDefaultStyle(text),
			stylePrefix: this.getDefaultStylePrefix(),
		};
	}

	private renderToken(
		token: Token,
		width: number,
		nextTokenType?: string,
		styleContext?: InlineStyleContext,
	): string[] {
		const lines: string[] = [];

		switch (token.type) {
			case "heading": {
				const headingLevel = token.depth;
				const headingPrefix = `${"#".repeat(headingLevel)} `;

				// Build a heading-specific style context so inline tokens (codespan, bold, etc.)
				// restore heading styling after their own ANSI resets instead of falling back to
				// the default text style.
				let headingStyleFn: (text: string) => string;
				if (headingLevel === 1) {
					headingStyleFn = (text: string) => this.theme.heading(this.theme.bold(this.theme.underline(text)));
				} else {
					headingStyleFn = (text: string) => this.theme.heading(this.theme.bold(text));
				}

				const headingStyleContext: InlineStyleContext = {
					applyText: headingStyleFn,
					stylePrefix: this.getStylePrefix(headingStyleFn),
				};

				const headingText = this.renderInlineTokens(token.tokens || [], headingStyleContext);
				const styledHeading = headingLevel >= 3 ? headingStyleFn(headingPrefix) + headingText : headingText;
				lines.push(styledHeading);
				if (blankLineAfter(token.type, nextTokenType)) {
					lines.push(""); // Add spacing after headings (unless space token follows)
				}
				break;
			}

			case "paragraph": {
				const paragraphText = this.renderInlineTokens(token.tokens || [], styleContext);
				lines.push(paragraphText);
				// Don't add spacing if next token is space or list
				if (blankLineAfter(token.type, nextTokenType)) {
					lines.push("");
				}
				break;
			}

			case "text":
				lines.push(this.renderInlineTokens([token], styleContext));
				break;

			case "latexBlock": {
				const latexToken = token as LatexToken;
				let rendered =
					!latexToken.pending && this.options.renderLatex !== false
						? renderLatex(latexToken.text, { display: true })
						: undefined;
				// A 2D layout cannot be wrapped row by row; fall back to the raw source when it does not fit.
				if (rendered === undefined || rendered.split("\n").some((line) => visibleWidth(line) > width)) {
					rendered = latexToken.raw.trim();
				}
				for (const line of rendered.split("\n")) {
					lines.push(this.applyDefaultStyle(line));
				}
				if (blankLineAfter(token.type, nextTokenType)) {
					lines.push("");
				}
				break;
			}

			case "code": {
				const indent = this.theme.codeBlockIndent ?? "  ";
				lines.push(this.theme.codeBlockBorder(`\`\`\`${token.lang || ""}`));
				for (const codeLine of this.codeLines(token as Tokens.Code)) {
					lines.push(`${indent}${codeLine}`);
				}
				lines.push(this.theme.codeBlockBorder("```"));
				if (blankLineAfter(token.type, nextTokenType)) {
					lines.push(""); // Add spacing after code blocks (unless space token follows)
				}
				break;
			}

			case "list": {
				const listLines = this.renderList(token as Tokens.List, 0, width, styleContext);
				lines.push(...listLines);
				// Don't add spacing after lists if a space token follows
				// (the space token will handle it)
				break;
			}

			case "table": {
				const tableLines = this.renderTable(token as Tokens.Table, width, nextTokenType, styleContext);
				lines.push(...tableLines);
				break;
			}

			case "blockquote": {
				const { prefix: quoteStylePrefix, apply: applyQuoteStyle } = this.quoteStyle();

				// With no room for another border ("│ " plus at least one content column), render the
				// nested content without one. Otherwise each extra level re-wraps every child line at
				// width 1 and the output grows exponentially with nesting depth.
				if (width < 3) {
					const quoteTokens = token.tokens || [];
					for (let i = 0; i < quoteTokens.length; i++) {
						for (const line of this.renderToken(quoteTokens[i]!, width, quoteTokens[i + 1]?.type, styleContext)) {
							lines.push(line);
						}
					}
					break;
				}

				// Calculate available width for quote content (subtract border "│ " = 2 chars)
				const quoteContentWidth = width - 2;

				// Blockquotes contain block-level tokens (paragraph, list, code, etc.), so render
				// children with renderToken() instead of renderInlineTokens().
				// Default message style should not apply inside blockquotes.
				const quoteInlineStyleContext: InlineStyleContext = {
					applyText: (text: string) => text,
					stylePrefix: quoteStylePrefix,
				};
				const quoteTokens = token.tokens || [];
				const renderedQuoteLines: string[] = [];
				for (let i = 0; i < quoteTokens.length; i++) {
					const quoteToken = quoteTokens[i]!;
					const nextQuoteToken = quoteTokens[i + 1];
					for (const line of this.renderToken(
						quoteToken,
						quoteContentWidth,
						nextQuoteToken?.type,
						quoteInlineStyleContext,
					)) {
						renderedQuoteLines.push(line);
					}
				}

				// Avoid rendering an extra empty quote line before the outer blockquote spacing.
				while (renderedQuoteLines.length > 0 && renderedQuoteLines[renderedQuoteLines.length - 1] === "") {
					renderedQuoteLines.pop();
				}

				for (const quoteLine of renderedQuoteLines) {
					const styledLine = applyQuoteStyle(quoteLine);
					const wrappedLines = wrapTextWithAnsi(styledLine, quoteContentWidth);
					for (const wrappedLine of wrappedLines) {
						lines.push(this.theme.quoteBorder("│ ") + wrappedLine);
					}
				}
				if (blankLineAfter(token.type, nextTokenType)) {
					lines.push(""); // Add spacing after blockquotes (unless space token follows)
				}
				break;
			}

			case "hr":
				lines.push(this.theme.hr("─".repeat(Math.max(0, Math.min(width, 80)))));
				if (blankLineAfter(token.type, nextTokenType)) {
					lines.push(""); // Add spacing after horizontal rules (unless space token follows)
				}
				break;

			case "html":
				// Render HTML as plain text (escaped for terminal), without its comments
				if ("raw" in token && typeof token.raw === "string") {
					lines.push(this.applyDefaultStyle(stripHtmlComments(token.raw).trim()));
				}
				break;

			case "space":
				// Space tokens represent blank lines in markdown
				lines.push("");
				break;

			default:
				// Handle any other token types as plain text
				if ("text" in token && typeof token.text === "string") {
					lines.push(token.text);
				}
		}

		return lines;
	}

	/** The style a quote gives each of its lines, and the prefix that restores it after an inline style ends. */
	private quoteStyle(): { prefix: string; apply: (line: string) => string } {
		const quoteStyle = (text: string) => this.theme.quote(this.theme.italic(text));
		const prefix = this.getStylePrefix(quoteStyle);
		const apply = (line: string): string => {
			if (!prefix) {
				return quoteStyle(line);
			}
			const lineWithReappliedStyle = line.replace(/\x1b\[0m/g, `\x1b[0m${prefix}`);
			return quoteStyle(lineWithReappliedStyle);
		};
		return { prefix, apply };
	}

	/** The styled lines of a code block, highlighted once per block for the same code. */
	private codeLines(token: Tokens.Code): string[] {
		if (!this.theme.highlightCode) {
			// Split code by newlines and style each line
			return token.text.split("\n").map((codeLine) => this.theme.codeBlock(codeLine));
		}
		const key = `${token.lang ?? ""}\0${token.text}`;
		const block = this.highlightingBlock;
		let highlighted = block?.highlightedCode?.get(key);
		if (!highlighted) {
			highlighted = this.theme.highlightCode(token.text, token.lang);
			if (block) (block.highlightedCode ??= new Map()).set(key, highlighted);
		}
		return highlighted;
	}

	private renderInlineTokens(tokens: Token[], styleContext?: InlineStyleContext): string {
		let result = "";
		const resolvedStyleContext = styleContext ?? this.getDefaultInlineStyleContext();
		const { applyText, stylePrefix } = resolvedStyleContext;
		const applyTextWithNewlines = (text: string): string => {
			const segments: string[] = text.split("\n");
			return segments.map((segment: string) => applyText(segment)).join("\n");
		};

		// After a skipped HTML comment, drop the next text's leading space if the text before ended with one,
		// so "a <!-- c --> b" renders as "a b".
		let dropLeadingSpace = false;
		for (let i = 0; i < tokens.length; i++) {
			let token = tokens[i]!;
			if (dropLeadingSpace && token.type === "text" && !token.tokens?.length && /^[ \t]/.test(token.text)) {
				token = { ...token, text: token.text.replace(/^[ \t]+/, "") };
			}
			dropLeadingSpace = false;
			switch (token.type) {
				case "latex": {
					const latexToken = token as LatexToken;
					const rendered =
						!latexToken.pending && this.options.renderLatex !== false
							? (renderLatex(latexToken.text) ?? latexToken.raw)
							: latexToken.raw;
					result += applyTextWithNewlines(rendered);
					break;
				}

				case "escape":
					result += applyTextWithNewlines(this.options.preserveBackslashEscapes ? token.raw : token.text);
					break;

				case "text":
					// Text tokens in list items can have nested tokens for inline formatting
					if (token.tokens && token.tokens.length > 0) {
						result += this.renderInlineTokens(token.tokens, resolvedStyleContext);
					} else {
						result += applyTextWithNewlines(token.text);
					}
					break;

				case "paragraph":
					// Paragraph tokens contain nested inline tokens
					result += this.renderInlineTokens(token.tokens || [], resolvedStyleContext);
					break;

				case "strong": {
					const boldContent = this.renderInlineTokens(token.tokens || [], resolvedStyleContext);
					// Prefer `theme.strong` for emphasised spans; fall back to
					// `theme.bold` so themes without a dedicated strong handler keep
					// working. Structural bold (headings, inline style contexts)
					// deliberately keeps `theme.bold` so an outer wrapper's fg can win.
					const strongFn = this.theme.strong ?? this.theme.bold;
					result += strongFn(boldContent) + stylePrefix;
					break;
				}

				case "em": {
					const italicContent = this.renderInlineTokens(token.tokens || [], resolvedStyleContext);
					result += this.theme.italic(italicContent) + stylePrefix;
					break;
				}

				case "codespan":
					result += this.theme.code(token.text) + stylePrefix;
					break;

				case "link": {
					const linkText = this.renderInlineTokens(token.tokens || [], resolvedStyleContext);
					const styledLink = this.theme.link(this.theme.underline(linkText));
					if (getCapabilities().hyperlinks) {
						// OSC 8: render as a clickable hyperlink. The URL is not printed inline,
						// so we always show only the link text regardless of whether it matches href.
						result += hyperlink(styledLink, token.href) + stylePrefix;
					} else {
						// Fallback: print URL in parentheses when text differs from href.
						// Compare raw token.text (not styled) against href for the equality check.
						// For mailto: links strip the prefix (autolinked emails use text="foo@bar.com"
						// but href="mailto:foo@bar.com").
						const hrefForComparison = token.href.startsWith("mailto:") ? token.href.slice(7) : token.href;
						if (token.text === token.href || token.text === hrefForComparison) {
							result += styledLink + stylePrefix;
						} else {
							result += styledLink + this.theme.linkUrl(` (${token.href})`) + stylePrefix;
						}
					}
					break;
				}

				case "br":
					result += "\n";
					break;

				case "del": {
					const delContent = this.renderInlineTokens(token.tokens || [], resolvedStyleContext);
					result += this.theme.strikethrough(delContent) + stylePrefix;
					break;
				}

				case "html":
					// Render inline HTML as plain text; comments are hidden
					if (token.raw.startsWith("<!--")) {
						dropLeadingSpace = i === 0 || /[ \t]$/.test(tokens[i - 1]!.raw);
					} else {
						result += applyTextWithNewlines(token.raw);
					}
					break;

				default:
					// Handle any other inline token types as plain text
					if ("text" in token && typeof token.text === "string") {
						result += applyTextWithNewlines(token.text);
					}
			}
		}

		while (stylePrefix && result.endsWith(stylePrefix)) {
			result = result.slice(0, -stylePrefix.length);
		}

		return result;
	}

	private getOrderedListMarker(item: Tokens.ListItem): string | undefined {
		const match = /^(?: {0,3})(\d{1,9}[.)])[ \t]+/.exec(item.raw);
		return match ? `${match[1]} ` : undefined;
	}

	private getUnorderedListMarker(item: Tokens.ListItem): string | undefined {
		const match = /^(?: {0,3})([-+*])(?:[ \t]+|(?=\r?\n|$))/.exec(item.raw);
		return match ? `${match[1]} ` : undefined;
	}

	private listBulletText(token: Tokens.List, index: number, preserveSourceMarker: boolean): string {
		const item = token.items[index]!;
		const startNumber = typeof token.start === "number" ? token.start : 1;
		if (token.ordered) {
			return preserveSourceMarker
				? (this.getOrderedListMarker(item) ?? `${startNumber + index}. `)
				: `${startNumber + index}. `;
		}
		return preserveSourceMarker ? (this.getUnorderedListMarker(item) ?? "- ") : "- ";
	}

	/** The bullet or number of a list item, with its task box. */
	private listMarker(token: Tokens.List, index: number): string {
		const item = token.items[index]!;
		const bullet = this.listBulletText(token, index, Boolean(this.options.preserveOrderedListMarkers));
		const taskMarker = item.task ? `[${item.checked ? "x" : " "}] ` : "";
		return bullet + taskMarker;
	}

	/**
	 * Render a list with proper nesting support
	 */
	private renderList(token: Tokens.List, depth: number, width: number, styleContext?: InlineStyleContext): string[] {
		const lines: string[] = [];
		const indent = LIST_INDENT.repeat(depth);

		for (let i = 0; i < token.items.length; i++) {
			const item = token.items[i]!;
			const isLastItem = i === token.items.length - 1;
			const marker = this.listMarker(token, i);
			const firstPrefix = indent + this.theme.listBullet(marker);
			const continuationPrefix = indent + " ".repeat(visibleWidth(marker));
			const itemWidth = Math.max(1, width - visibleWidth(firstPrefix));
			let renderedAnyLine = false;

			for (const itemToken of item.tokens) {
				if (itemToken.type === "list") {
					lines.push(...this.renderList(itemToken as Tokens.List, depth + 1, width, styleContext));
					renderedAnyLine = true;
					continue;
				}

				const itemLines = this.renderToken(itemToken, itemWidth, undefined, styleContext);
				for (const line of itemLines) {
					for (const wrappedLine of wrapTextWithAnsi(line, itemWidth)) {
						const linePrefix = renderedAnyLine ? continuationPrefix : firstPrefix;
						lines.push(linePrefix + wrappedLine);
						renderedAnyLine = true;
					}
				}
			}

			if (!renderedAnyLine) {
				lines.push(firstPrefix);
			}

			if (token.loose && !isLastItem) {
				lines.push("");
			}
		}

		return lines;
	}

	/**
	 * Wrap a table cell to fit into a column.
	 *
	 * Delegates to wrapTextWithAnsi() so ANSI codes + long tokens are handled
	 * consistently with the rest of the renderer.
	 */
	private wrapCellText(text: string, maxWidth: number, stylePrefix = ""): string[] {
		const lines = wrapTextWithAnsi(text, Math.max(1, maxWidth));
		return lines.map((line, index) => {
			// Reset text styles after each non-final fragment, then restore the surrounding style before padding and borders.
			const styleReset = index < lines.length - 1 ? "\x1b[22;23;24;25;27;28;29;39m" : "";
			return `${line}${styleReset}${stylePrefix}`;
		});
	}

	/** The rendered text of each cell of a table, the header row first. */
	private tableCellTexts(token: Tokens.Table, styleContext?: InlineStyleContext): string[][] {
		return [token.header, ...token.rows].map((row) =>
			row.map((cell) => this.renderInlineTokens(cell.tokens || [], styleContext)),
		);
	}

	/**
	 * Render a table with width-aware cell wrapping.
	 * Cells that don't fit are wrapped to multiple lines.
	 */
	private renderTable(
		token: Tokens.Table,
		availableWidth: number,
		nextTokenType?: string,
		styleContext?: InlineStyleContext,
	): string[] {
		const lines: string[] = [];
		const numCols = token.header.length;

		if (numCols === 0) {
			return lines;
		}

		if (availableWidth < minTableWidth(numCols)) {
			// Too narrow to render a stable table. Fall back to raw markdown.
			const fallbackLines = token.raw ? wrapTextWithAnsi(token.raw, availableWidth) : [];
			if (blankLineAfter(token.type, nextTokenType)) {
				fallbackLines.push("");
			}
			return fallbackLines;
		}

		const [headerTexts, ...rowTexts] = this.tableCellTexts(token, styleContext);
		const columnWidths = allocateTableColumns(measureTableColumns([headerTexts!, ...rowTexts], numCols), availableWidth);

		// Render top border
		const topBorderCells = columnWidths.map((w) => "─".repeat(w));
		lines.push(`┌─${topBorderCells.join("─┬─")}─┐`);

		// Render header with wrapping
		const headerCellLines: string[][] = headerTexts!.map((text, i) => {
			return this.wrapCellText(text, columnWidths[i]!, styleContext?.stylePrefix);
		});
		const headerLineCount = Math.max(...headerCellLines.map((c) => c.length));

		for (let lineIdx = 0; lineIdx < headerLineCount; lineIdx++) {
			const rowParts = headerCellLines.map((cellLines, colIdx) => {
				const text = cellLines[lineIdx] || "";
				const padded = text + " ".repeat(Math.max(0, columnWidths[colIdx]! - visibleWidth(text)));
				return this.theme.bold(padded);
			});
			lines.push(`│ ${rowParts.join(" │ ")} │`);
		}

		// Render separator
		const separatorCells = columnWidths.map((w) => "─".repeat(w));
		const separatorLine = `├─${separatorCells.join("─┼─")}─┤`;
		lines.push(separatorLine);

		// Render rows with wrapping
		for (let rowIndex = 0; rowIndex < rowTexts.length; rowIndex++) {
			const rowCellLines: string[][] = rowTexts[rowIndex]!.map((text, i) => {
				return this.wrapCellText(text, columnWidths[i]!, styleContext?.stylePrefix);
			});
			const rowLineCount = Math.max(...rowCellLines.map((c) => c.length));

			for (let lineIdx = 0; lineIdx < rowLineCount; lineIdx++) {
				const rowParts = rowCellLines.map((cellLines, colIdx) => {
					const text = cellLines[lineIdx] || "";
					return text + " ".repeat(Math.max(0, columnWidths[colIdx]! - visibleWidth(text)));
				});
				lines.push(`│ ${rowParts.join(" │ ")} │`);
			}

			if (rowIndex < rowTexts.length - 1) {
				lines.push(separatorLine);
			}
		}

		// Render bottom border
		const bottomBorderCells = columnWidths.map((w) => "─".repeat(w));
		lines.push(`└─${bottomBorderCells.join("─┴─")}─┘`);

		if (blankLineAfter(token.type, nextTokenType)) {
			lines.push(""); // Add spacing after table
		}
		return lines;
	}
}
