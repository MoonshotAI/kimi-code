import { Input } from "./components/input.ts";
import { getKeybindings } from "./keybindings.ts";
import type { KeyId } from "./keys.ts";
import { completeScreenLabels, type ScreenLabels } from "./screen-labels.ts";
import type { Component, Focusable, TuiMouseEvent, TuiMouseEventResult } from "./tui.ts";
import { getGraphemeSegmenter, stripTerminalSequences, truncateToWidth, visibleWidth } from "./utils.ts";

const segmenter = getGraphemeSegmenter();

export interface SearchSourceSpan {
	textStart: number;
	textEnd: number;
	row: number;
	startCol: number;
	endCol: number;
	linearColumns: boolean;
}

export interface SearchCorpus {
	text: string;
	spans: SearchSourceSpan[];
}

export interface AltScreenSearchSegment {
	row: number;
	startCol: number;
	endCol: number;
}

export interface AltScreenSearchMatch {
	segments: AltScreenSearchSegment[];
}

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/**
 * Joins the text a search looks in. Each run of text keeps the cells it came from. Whitespace between two runs becomes
 * one space, so a query can match across it. A barrier, such as a border between two runs, becomes a line break, which
 * no normalized query contains, so no match crosses it.
 */
export class SearchCorpusBuilder {
	private readonly chunks: string[] = [];
	private readonly spans: SearchSourceSpan[] = [];
	private length = 0;
	private pending = "";

	space(): void {
		if (this.length > 0 && this.pending === "") this.pending = " ";
	}

	barrier(): void {
		if (this.length > 0) this.pending = "\n";
	}

	text(text: string, row: number, startCol: number, endCol: number, linearColumns: boolean): void {
		if (this.pending !== "") {
			this.chunks.push(this.pending);
			this.length += 1;
			this.pending = "";
		}
		this.chunks.push(text);
		this.spans.push({ textStart: this.length, textEnd: this.length + text.length, row, startCol, endCol, linearColumns });
		this.length += text.length;
	}

	build(): SearchCorpus {
		return { text: this.chunks.join(""), spans: this.spans };
	}
}

export interface SearchLineScan {
	/** Whitespace `width` columns wide at `column`. */
	space(column: number, width: number): void;
	/** A run of text from `startCol` to `endCol`, with one column per UTF-16 unit when `linearColumns` is true. */
	text(text: string, startCol: number, endCol: number, linearColumns: boolean): void;
}

/** Reads a line without escape codes into runs of text and the whitespace between them. */
export function scanSearchLine(line: string, scan: SearchLineScan): void {
	let column = 0;
	// Rendered transcripts are overwhelmingly ASCII. Index complete non-space
	// runs at once instead of segmenting and allocating one mapping per cell.
	if (PRINTABLE_ASCII.test(line)) {
		let index = 0;
		while (index < line.length) {
			if (line.charCodeAt(index) === 0x20) {
				scan.space(column, 1);
				column += 1;
				index += 1;
				continue;
			}
			let end = index + 1;
			while (end < line.length && line.charCodeAt(end) !== 0x20) end += 1;
			scan.text(line.slice(index, end), column, column + end - index, true);
			column += end - index;
			index = end;
		}
		return;
	}
	for (const grapheme of segmenter.segment(line)) {
		const text = grapheme.segment;
		const width = visibleWidth(text);
		if (/^\s+$/u.test(text)) scan.space(column, width);
		else scan.text(text, column, column + width, false);
		column += width;
	}
}

function buildSearchCorpus(lines: readonly string[]): SearchCorpus {
	const corpus = new SearchCorpusBuilder();
	for (let row = 0; row < lines.length; row++) {
		scanSearchLine(stripTerminalSequences(lines[row] ?? ""), {
			space: () => corpus.space(),
			text: (text, startCol, endCol, linearColumns) => corpus.text(text, row, startCol, endCol, linearColumns),
		});
		corpus.space();
	}
	return corpus.build();
}

export function normalizeQuery(query: string): string {
	return query.replace(/\s+/gu, " ").trim();
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Finds the query in the corpus. `inSpan`, when given, learns each run of text a match takes, as the index of the span
 * and the part of the corpus text it takes from it.
 */
export function findSearchCorpusMatches(
	corpus: SearchCorpus,
	normalizedQuery: string,
	inSpan?: (match: number, span: number, start: number, end: number) => void,
): AltScreenSearchMatch[] {
	if (!normalizedQuery) return [];
	const expression = new RegExp(escapeRegExp(normalizedQuery), "giu");
	const matches: AltScreenSearchMatch[] = [];
	let spanIndex = 0;

	for (const match of corpus.text.matchAll(expression)) {
		const start = match.index;
		const end = start + match[0].length;
		while (spanIndex < corpus.spans.length && corpus.spans[spanIndex]!.textEnd <= start) spanIndex += 1;

		const segments: AltScreenSearchSegment[] = [];
		for (let index = spanIndex; index < corpus.spans.length; index++) {
			const span = corpus.spans[index]!;
			if (span.textStart >= end) break;
			if (span.textEnd <= start) continue;
			inSpan?.(matches.length, index, Math.max(start, span.textStart), Math.min(end, span.textEnd));
			const startCol = span.linearColumns
				? span.startCol + Math.max(start, span.textStart) - span.textStart
				: span.startCol;
			const endCol = span.linearColumns ? span.startCol + Math.min(end, span.textEnd) - span.textStart : span.endCol;
			const previous = segments[segments.length - 1];
			if (previous && previous.row === span.row && startCol <= previous.endCol) {
				previous.endCol = Math.max(previous.endCol, endCol);
			} else {
				segments.push({ row: span.row, startCol, endCol });
			}
		}
		while (spanIndex < corpus.spans.length && corpus.spans[spanIndex]!.textEnd <= end) spanIndex += 1;
		if (segments.length > 0) matches.push({ segments });
	}

	return matches;
}

export interface AltScreenSearchResult {
	matches: AltScreenSearchMatch[];
	changed: boolean;
}

/** Cache the searchable corpus and matches while rendered transcript lines remain unchanged. */
export class AltScreenSearchIndex {
	private sourceLines: string[] | undefined;
	private corpus: SearchCorpus | undefined;
	private normalizedQuery: string | undefined;
	private matches: AltScreenSearchMatch[] = [];

	search(lines: readonly string[], query: string): AltScreenSearchResult {
		let sourceChanged = this.sourceLines?.length !== lines.length;
		if (!sourceChanged && this.sourceLines) {
			for (let index = 0; index < lines.length; index++) {
				if (this.sourceLines[index] === lines[index]) continue;
				sourceChanged = true;
				break;
			}
		}
		if (sourceChanged || !this.corpus) {
			this.sourceLines = Array.from(lines);
			this.corpus = buildSearchCorpus(lines);
		}

		const normalizedQuery = normalizeQuery(query);
		const changed = sourceChanged || normalizedQuery !== this.normalizedQuery;
		if (changed) {
			this.normalizedQuery = normalizedQuery;
			this.matches = findSearchCorpusMatches(this.corpus, normalizedQuery);
		}
		return { matches: this.matches, changed };
	}
}

export function findAltScreenSearchMatches(lines: readonly string[], query: string): AltScreenSearchMatch[] {
	const normalizedQuery = normalizeQuery(query);
	return normalizedQuery ? findSearchCorpusMatches(buildSearchCorpus(lines), normalizedQuery) : [];
}

export function getAltScreenSearchMatchKey(match: AltScreenSearchMatch): string {
	const first = match.segments[0];
	const last = match.segments[match.segments.length - 1];
	return first && last ? `${first.row}:${first.startCol}:${last.row}:${last.endCol}` : "";
}

function formatKey(key: KeyId | undefined): string {
	return key
		? key
				.split("+")
				.map((part) => {
					if (process.platform === "darwin" && part.toLowerCase() === "alt") return "Option";
					return part.charAt(0).toUpperCase() + part.slice(1);
				})
				.join("+")
		: "Unbound";
}

function formatSearchNavigationLabel(direction: -1 | 1, key: KeyId | undefined, labels: ScreenLabels): string {
	if (direction === -1 && key?.toLowerCase() === "up") return `↑ ${labels.searchPrevious}`;
	if (direction === 1 && key?.toLowerCase() === "down") return `↓ ${labels.searchNext}`;
	return `${direction < 0 ? "↑" : "↓"} ${formatKey(key)}`;
}

/** What the search box shows at a width; see AltScreenSearchComponent.layoutBox(). */
export interface AltScreenSearchBoxLayout {
	/** The columns inside the border. */
	readonly innerWidth: number;
	readonly inputWidth: number;
	/** The result to show after the query, such as "2/5" or "No matches"; empty for none. */
	readonly result: string;
	/** The labels of the navigation buttons, or undefined when they do not fit. */
	readonly navigation: { readonly previous: string; readonly separator: string; readonly next: string } | undefined;
}

export class AltScreenSearchComponent implements Component, Focusable {
	readonly labels: ScreenLabels;
	private readonly input: Input;
	private readonly onQueryChange: (query: string) => void;
	private readonly navigationButtonStyle: (text: string, hovered: boolean) => string;
	private resultCount = 0;
	private resultIndex = -1;
	private previousButtonStart = -1;
	private previousButtonEnd = -1;
	private nextButtonStart = -1;
	private nextButtonEnd = -1;
	private inputAreaWidth = 0;
	private hoveredNavigationDirection: -1 | 1 | undefined;
	private _focused = false;
	/** False when the host draws the box itself and shows the component only to give it the keyboard focus. */
	rendersBox = true;

	constructor(
		onQueryChange: (query: string) => void,
		navigationButtonStyle: (text: string, hovered: boolean) => string = (text) => text,
		labels: ScreenLabels = completeScreenLabels(),
	) {
		this.onQueryChange = onQueryChange;
		this.navigationButtonStyle = navigationButtonStyle;
		this.labels = labels;
		this.input = new Input({
			prompt: " ",
			placeholder: labels.searchPlaceholder,
			placeholderStyle: (text) => `\x1b[2m${text}\x1b[22m`,
		});
	}

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.input.focused = value;
	}

	setQuery(query: string): void {
		this.input.setValue(query);
		this.input.setCursor(query.length);
	}

	getQuery(): string {
		return this.input.getValue();
	}

	setResult(index: number, count: number): void {
		this.resultIndex = index;
		this.resultCount = count;
	}

	getNavigationDirectionAt(row: number, column: number): -1 | 1 | undefined {
		if (row !== 2) return undefined;
		if (column >= this.previousButtonStart && column < this.previousButtonEnd) return -1;
		if (column >= this.nextButtonStart && column < this.nextButtonEnd) return 1;
		return undefined;
	}

	setHoveredNavigationDirection(direction: -1 | 1 | undefined): boolean {
		if (direction === this.hoveredNavigationDirection) return false;
		this.hoveredNavigationDirection = direction;
		return true;
	}

	handleInput(data: string): void {
		const previous = this.input.getValue();
		this.input.handleInput(data);
		const query = this.input.getValue();
		if (query !== previous) this.onQueryChange(query);
	}

	// The input lives on row 1 inside the border, starting after the "│"
	// column; translate into its frame so clicks can position the caret.
	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		if (event.y !== 1 || event.x < 1 || event.x >= 1 + this.inputAreaWidth) return undefined;
		return this.input.handleMouse({
			...event,
			x: event.x - 1,
			y: 0,
			width: this.inputAreaWidth,
			height: 1,
		});
	}

	invalidate(): void {
		this.input.invalidate();
	}

	/**
	 * What the box shows at `width`, its border included: the result after the query, the width left for the query,
	 * and the labels of the navigation buttons, which stand on the bottom border when they fit.
	 */
	layoutBox(width: number): AltScreenSearchBoxLayout {
		const innerWidth = Math.max(0, Math.max(1, width) - 2);
		const query = this.input.getValue();
		const result = !query.trim()
			? ""
			: this.resultCount === 0
				? this.labels.searchNoMatches
				: `${this.resultIndex + 1}/${this.resultCount}`;
		const visibleResult = truncateToWidth(result, Math.max(0, innerWidth - 3), "");
		const inputWidth = Math.max(0, innerWidth - (visibleResult ? visibleWidth(visibleResult) + 2 : 0));
		this.inputAreaWidth = inputWidth;

		const keybindings = getKeybindings();
		const previousKey = keybindings.getKeys("tui.altScreen.searchPrevious")[0];
		const nextKey = keybindings.getKeys("tui.altScreen.searchNext")[0];
		let previous = formatSearchNavigationLabel(-1, previousKey, this.labels);
		let next = formatSearchNavigationLabel(1, nextKey, this.labels);
		let separator = " · ";
		// One column of rule at each end, and a space at each side of the buttons.
		const controlsSpace = Math.max(0, innerWidth - 3);
		if (visibleWidth(previous) + visibleWidth(separator) + visibleWidth(next) > controlsSpace) {
			previous = "↑";
			next = "↓";
			separator = " ";
		}
		const fits = visibleWidth(previous) + visibleWidth(separator) + visibleWidth(next) <= controlsSpace;
		return {
			innerWidth,
			inputWidth,
			result: visibleResult,
			navigation: fits ? { previous, separator, next } : undefined,
		};
	}

	/** The query input at `width`, on one line. */
	renderInput(width: number): string {
		return truncateToWidth(this.input.render(Math.max(1, width))[0] ?? "", width, "");
	}

	/** Renders the box at a width, or no lines when the host draws the box itself. */
	render(width: number): string[] {
		if (!this.rendersBox) return [];
		const safeWidth = Math.max(1, width);
		const { innerWidth, inputWidth, result, navigation } = this.layoutBox(width);
		const resultText = result ? `\x1b[2m ${result} \x1b[22m` : "";
		const inputLine = this.renderInput(inputWidth);
		const inputPadding = " ".repeat(Math.max(0, inputWidth - visibleWidth(inputLine)));
		const content = `${inputLine}${inputPadding}${resultText}`;

		const previousButton = navigation?.previous ?? "";
		const nextButton = navigation?.next ?? "";
		const separator = navigation?.separator ?? "";
		const controlsWidth = visibleWidth(previousButton) + visibleWidth(separator) + visibleWidth(nextButton);
		const renderedButtons = navigation
			? this.navigationButtonStyle(previousButton, this.hoveredNavigationDirection === -1) +
				separator +
				this.navigationButtonStyle(nextButton, this.hoveredNavigationDirection === 1)
			: "";
		const outerGapWidth = 1;
		const outerGapsWidth = navigation ? outerGapWidth * 2 : 0;
		const rightRuleWidth = renderedButtons && innerWidth > controlsWidth + outerGapsWidth ? 1 : 0;
		const leftRuleWidth = Math.max(0, innerWidth - controlsWidth - outerGapsWidth - rightRuleWidth);
		const previousStart = 1 + leftRuleWidth + outerGapWidth;
		this.previousButtonStart = navigation ? previousStart : -1;
		this.previousButtonEnd = navigation ? previousStart + visibleWidth(previousButton) : -1;
		this.nextButtonStart = navigation ? this.previousButtonEnd + visibleWidth(separator) : -1;
		this.nextButtonEnd = navigation ? this.nextButtonStart + visibleWidth(nextButton) : -1;

		if (safeWidth === 1) return ["┌", "│", "└"];
		return [
			`┌${"─".repeat(innerWidth)}┐`,
			`│${content}│`,
			`└${"─".repeat(leftRuleWidth)}${renderedButtons ? " " : ""}${renderedButtons}${renderedButtons ? " " : ""}${"─".repeat(rightRuleWidth)}┘`,
		];
	}
}
