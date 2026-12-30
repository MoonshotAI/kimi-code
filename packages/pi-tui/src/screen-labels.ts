/** Text of the fullscreen screens that an app can give in the language of its user. Key names stay in English. */
export interface ScreenLabels {
	/** Shown in the search box while it has no query. */
	searchPlaceholder: string;
	/** Shown in the search box when nothing matches the query. */
	searchNoMatches: string;
	/**
	 * Names the button to the previous match, after the arrow the screen draws. The button names the key instead when
	 * that is not the Up key.
	 */
	searchPrevious: string;
	/** Names the button to the next match in the same way, or the key instead when that is not the Down key. */
	searchNext: string;
	/** Flashed when a copy succeeded. TuiDomScreen flashes neither this nor `copyFailed`. */
	copied: string;
	/** Flashed when a copy failed without an error message. */
	copyFailed: string;
}

export function completeScreenLabels(labels: Partial<ScreenLabels> = {}): ScreenLabels {
	return {
		searchPlaceholder: labels.searchPlaceholder ?? "Find in transcript",
		searchNoMatches: labels.searchNoMatches ?? "No matches",
		searchPrevious: labels.searchPrevious ?? "Previous",
		searchNext: labels.searchNext ?? "Next",
		copied: labels.copied ?? "Copied!",
		copyFailed: labels.copyFailed ?? "Copy failed",
	};
}
