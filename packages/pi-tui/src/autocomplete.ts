import { spawn } from "child_process";
import { readdirSync, statSync } from "fs";
import { homedir } from "os";
import { basename, dirname, isAbsolute, join, sep } from "path";
import { fuzzyFilter } from "./fuzzy.ts";
import { autocompleteBoundaryRegex, autocompleteSeparatorRegex } from "./utils.ts";

const PATH_DELIMITERS = new Set([" ", "\t", '"', "'", "="]);
const tokenStartRegex = new RegExp(`${autocompleteBoundaryRegex.source}$`, "u");
// Opening wrappers that may precede a path in prose, mapped to their closing counterpart.
const PATH_WRAPPERS: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">", "`": "`" };

function toDisplayPath(value: string): string {
	return value.replace(/\\/g, "/");
}

function endsWithPathSeparator(path: string): boolean {
	return path.endsWith("/") || path.endsWith(sep);
}

function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildFdPathQuery(query: string): string {
	const normalized = toDisplayPath(query);
	if (!normalized.includes("/")) {
		return escapeRegex(normalized);
	}

	const hasTrailingSeparator = normalized.endsWith("/");
	const trimmed = normalized.replace(/^\/+|\/+$/g, "");
	if (!trimmed) {
		return normalized;
	}

	const separatorPattern = "[\\\\/]";
	const segments = trimmed
		.split("/")
		.filter(Boolean)
		.map((segment) => escapeRegex(segment));

	let pattern = segments.join(separatorPattern);
	if (hasTrailingSeparator) {
		pattern += separatorPattern;
	}
	return pattern;
}

function findLastDelimiter(text: string): number {
	let lastDelimiter = -1;
	let index = 0;
	for (const character of text) {
		index += character.length;
		if (PATH_DELIMITERS.has(character) || autocompleteSeparatorRegex.test(character)) {
			lastDelimiter = index - 1;
		}
	}
	return lastDelimiter;
}

// Strip opening wrappers before a path, e.g. "(~/Dev" -> "~/Dev" or "`src/ma" -> "src/ma".
// Keep a wrapper if the token also contains its closer, e.g. "app/[slug]/pa" or "(group)/pa".
function stripLeadingWrappers(token: string): string {
	let result = token;
	while (result.length > 0) {
		const closer = PATH_WRAPPERS[result[0]!];
		if (!closer || result.includes(closer, 1)) {
			break;
		}
		result = result.slice(1);
	}
	return result;
}

function pathPrefixCandidates(text: string): string[] {
	const lastDelimiterIndex = findLastDelimiter(text);
	const token = lastDelimiterIndex === -1 ? text : text.slice(lastDelimiterIndex + 1);
	const stripped = stripLeadingWrappers(token);
	return stripped === token ? [token] : [stripped, token];
}

function findUnclosedQuoteStart(text: string): number | null {
	let inQuotes = false;
	let quoteStart = -1;

	for (let i = 0; i < text.length; i += 1) {
		if (text[i] === '"') {
			inQuotes = !inQuotes;
			if (inQuotes) {
				quoteStart = i;
			}
		}
	}

	return inQuotes ? quoteStart : null;
}

function isTokenStart(text: string, index: number): boolean {
	let start = index;
	while (start > 0 && PATH_WRAPPERS[text[start - 1]!]) {
		start -= 1;
	}
	return PATH_DELIMITERS.has(text[start - 1] ?? "") || tokenStartRegex.test(text.slice(0, start));
}

function extractQuotedPrefix(text: string): string | null {
	const quoteStart = findUnclosedQuoteStart(text);
	if (quoteStart === null) {
		return null;
	}

	if (quoteStart > 0 && text[quoteStart - 1] === "@") {
		if (!isTokenStart(text, quoteStart - 1)) {
			return null;
		}
		return text.slice(quoteStart - 1);
	}

	if (!isTokenStart(text, quoteStart)) {
		return null;
	}

	return text.slice(quoteStart);
}

function parsePathPrefix(prefix: string): { rawPrefix: string; isAtPrefix: boolean; isQuotedPrefix: boolean } {
	if (prefix.startsWith('@"')) {
		return { rawPrefix: prefix.slice(2), isAtPrefix: true, isQuotedPrefix: true };
	}
	if (prefix.startsWith('"')) {
		return { rawPrefix: prefix.slice(1), isAtPrefix: false, isQuotedPrefix: true };
	}
	if (prefix.startsWith("@")) {
		return { rawPrefix: prefix.slice(1), isAtPrefix: true, isQuotedPrefix: false };
	}
	return { rawPrefix: prefix, isAtPrefix: false, isQuotedPrefix: false };
}

function buildCompletionValue(
	path: string,
	options: { isDirectory: boolean; isAtPrefix: boolean; isQuotedPrefix: boolean },
): string {
	const needsQuotes = options.isQuotedPrefix || autocompleteSeparatorRegex.test(path);
	const prefix = options.isAtPrefix ? "@" : "";

	if (!needsQuotes) {
		return `${prefix}${path}`;
	}

	const openQuote = `${prefix}"`;
	const closeQuote = '"';
	return `${openQuote}${path}${closeQuote}`;
}

// Use fd to walk directory tree (fast, respects .gitignore)
async function walkDirectoryWithFd(
	baseDir: string,
	fdPath: string,
	query: string,
	maxResults: number,
	signal: AbortSignal,
	maxDepth?: number,
	includeGitignoredFiles = false,
	ignoreCase = false,
): Promise<Array<{ path: string; isDirectory: boolean }>> {
	const args = [
		"--base-directory",
		baseDir,
		"--max-results",
		String(maxResults),
		"--type",
		"f",
		"--type",
		"d",
		"--follow",
		"--hidden",
		"--exclude",
		".git",
		"--exclude",
		".git/*",
		"--exclude",
		".git/**",
	];

	if (ignoreCase) {
		args.push("--ignore-case");
	}

	if (includeGitignoredFiles) {
		args.push("--no-ignore-vcs");
	}

	if (maxDepth !== undefined) {
		args.push("--max-depth", String(maxDepth));
	}

	if (toDisplayPath(query).includes("/")) {
		args.push("--full-path");
	}

	if (query) {
		args.push(buildFdPathQuery(query));
	}

	return await new Promise((resolve) => {
		if (signal.aborted) {
			resolve([]);
			return;
		}

		const child = spawn(fdPath, args, {
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let resolved = false;

		const finish = (results: Array<{ path: string; isDirectory: boolean }>) => {
			if (resolved) return;
			resolved = true;
			signal.removeEventListener("abort", onAbort);
			resolve(results);
		};

		const onAbort = () => {
			if (child.exitCode === null) {
				child.kill("SIGKILL");
			}
		};

		signal.addEventListener("abort", onAbort, { once: true });
		child.stdout.setEncoding("utf-8");
		child.stdout.on("data", (chunk: string) => {
			stdout += chunk;
		});
		child.on("error", () => {
			finish([]);
		});
		child.on("close", (code) => {
			if (signal.aborted || code !== 0 || !stdout) {
				finish([]);
				return;
			}

			const lines = stdout.trim().split("\n").filter(Boolean);
			const results: Array<{ path: string; isDirectory: boolean }> = [];

			for (const line of lines) {
				const displayLine = toDisplayPath(line);
				const hasTrailingSeparator = displayLine.endsWith("/");
				const normalizedPath = hasTrailingSeparator ? displayLine.slice(0, -1) : displayLine;
				if (normalizedPath === ".git" || normalizedPath.startsWith(".git/") || normalizedPath.includes("/.git/")) {
					continue;
				}

				results.push({
					path: displayLine,
					isDirectory: hasTrailingSeparator,
				});
			}

			finish(results);
		});
	});
}

export interface AutocompleteItem {
	value: string;
	label: string;
	description?: string;
	/** Provider-specific metadata forwarded unchanged to applyCompletion. */
	data?: Record<string, unknown>;
}

type Awaitable<T> = T | Promise<T>;

export interface SlashCommand {
	name: string;
	description?: string;
	argumentHint?: string;
	// Function to get argument completions for this command
	// Returns null if no argument completion is available
	getArgumentCompletions?(argumentPrefix: string): Awaitable<AutocompleteItem[] | null>;
}

export interface AutocompleteSuggestions {
	items: AutocompleteItem[];
	prefix: string; // What we're matching against (e.g., "/" or "src/")
}

export interface AutocompleteContext {
	lines: string[];
	cursorLine: number;
	cursorCol: number;
}

export interface AutocompletePreviewContext extends AutocompleteContext {
	previous: AutocompleteContext & { suggestions: AutocompleteSuggestions };
}

export interface AutocompleteProvider {
	/** Characters that should naturally trigger this provider at token boundaries. */
	triggerCharacters?: string[];
	autocompleteDebounceMs?: number;
	getAutocompletePreview?(context: AutocompletePreviewContext): AutocompleteSuggestions | null;

	// Get autocomplete suggestions for current text/cursor position
	// Returns null if no suggestions available
	getSuggestions(
		lines: string[],
		cursorLine: number,
		cursorCol: number,
		options: {
			signal: AbortSignal;
			force?: boolean;
			onUpdate?: (suggestions: AutocompleteSuggestions | null) => void;
		},
	): Promise<AutocompleteSuggestions | null>;

	// Apply the selected item
	// Returns the new text and cursor position
	applyCompletion(
		lines: string[],
		cursorLine: number,
		cursorCol: number,
		item: AutocompleteItem,
		prefix: string,
	): {
		lines: string[];
		cursorLine: number;
		cursorCol: number;
	};

	// Check if file completion should trigger for explicit Tab completion
	shouldTriggerFileCompletion?(lines: string[], cursorLine: number, cursorCol: number): boolean;
}

// Combined provider that handles both slash commands and file paths
export class CombinedAutocompleteProvider implements AutocompleteProvider {
	private commands: (SlashCommand | AutocompleteItem)[];
	private basePath: string;
	private additionalBasePaths: string[];
	private fdPath: string | null;
	private includeGitignoredFiles: boolean;
	private ignoreCase: boolean;

	constructor(
		commands: (SlashCommand | AutocompleteItem)[] = [],
		basePath: string,
		fdPath: string | null = null,
		additionalBasePaths: readonly string[] = [],
		options: { includeGitignoredFiles?: boolean; ignoreCase?: boolean } = {},
	) {
		this.commands = commands;
		this.basePath = basePath;
		this.additionalBasePaths = additionalBasePaths.map((p) => toDisplayPath(p));
		this.fdPath = fdPath;
		this.includeGitignoredFiles = options.includeGitignoredFiles ?? false;
		this.ignoreCase = options.ignoreCase ?? false;
	}

	async getSuggestions(
		lines: string[],
		cursorLine: number,
		cursorCol: number,
		options: { signal: AbortSignal; force?: boolean },
	): Promise<AutocompleteSuggestions | null> {
		const currentLine = lines[cursorLine] || "";
		const textBeforeCursor = currentLine.slice(0, cursorCol);

		const atPrefixes = this.extractAtPrefixes(textBeforeCursor);
		if (atPrefixes.length > 0) {
			for (const atPrefix of atPrefixes) {
				const { rawPrefix, isQuotedPrefix } = parsePathPrefix(atPrefix);
				const suggestions = await this.getFuzzyFileSuggestions(rawPrefix, {
					isQuotedPrefix,
					signal: options.signal,
				});
				if (suggestions.length > 0) {
					return {
						items: suggestions,
						prefix: atPrefix,
					};
				}
			}
			return null;
		}

		const commandText = textBeforeCursor.trimStart();
		if (!options.force && commandText.startsWith("/")) {
			const spaceIndex = commandText.indexOf(" ");

			if (spaceIndex === -1) {
				const prefix = commandText.slice(1);
				const commandItems = this.commands.map((cmd) => {
					const name = "name" in cmd ? cmd.name : cmd.value;
					const hint = "argumentHint" in cmd && cmd.argumentHint ? cmd.argumentHint : undefined;
					const desc = cmd.description ?? "";
					const fullDesc = hint ? (desc ? `${hint} — ${desc}` : hint) : desc;
					return {
						name,
						label: name,
						description: fullDesc || undefined,
					};
				});

				const bareNameMatches = fuzzyFilter(commandItems, prefix, (item) =>
					item.name.startsWith("skill:") ? item.name.slice("skill:".length) : item.name,
				);
				const bareNameMatchSet = new Set(bareNameMatches);
				const fullNameOnlyMatches = fuzzyFilter(
					commandItems.filter((item) => item.name.startsWith("skill:") && !bareNameMatchSet.has(item)),
					prefix,
					(item) => item.name,
				);
				const filtered = [...bareNameMatches, ...fullNameOnlyMatches].map((item) => ({
					value: item.name,
					label: item.label,
					...(item.description && { description: item.description }),
				}));

				if (filtered.length === 0) return null;

				return {
					items: filtered,
					prefix: commandText,
				};
			}

			const commandName = commandText.slice(1, spaceIndex);
			const argumentText = commandText.slice(spaceIndex + 1);

			const command = this.commands.find((cmd) => {
				const name = "name" in cmd ? cmd.name : cmd.value;
				return name === commandName;
			});
			if (!command || !("getArgumentCompletions" in command) || !command.getArgumentCompletions) {
				return null;
			}

			const argumentSuggestions = await command.getArgumentCompletions(argumentText);
			if (!Array.isArray(argumentSuggestions) || argumentSuggestions.length === 0) {
				return null;
			}

			return {
				items: argumentSuggestions,
				prefix: argumentText,
			};
		}

		const pathMatches = this.extractPathPrefixes(textBeforeCursor, options.force ?? false);
		for (const pathMatch of pathMatches) {
			const suggestions = this.getFileSuggestions(pathMatch);
			if (suggestions.length > 0) {
				return {
					items: suggestions,
					prefix: pathMatch,
				};
			}
		}
		return null;
	}

	applyCompletion(
		lines: string[],
		cursorLine: number,
		cursorCol: number,
		item: AutocompleteItem,
		prefix: string,
	): { lines: string[]; cursorLine: number; cursorCol: number } {
		const currentLine = lines[cursorLine] || "";
		const beforePrefix = currentLine.slice(0, cursorCol - prefix.length);
		const afterCursor = currentLine.slice(cursorCol);
		const isQuotedPrefix = prefix.startsWith('"') || prefix.startsWith('@"');
		const hasLeadingQuoteAfterCursor = afterCursor.startsWith('"');
		const hasTrailingQuoteInItem = item.value.endsWith('"');
		const adjustedAfterCursor =
			isQuotedPrefix && hasTrailingQuoteInItem && hasLeadingQuoteAfterCursor ? afterCursor.slice(1) : afterCursor;

		// Check if we're completing a slash command (prefix starts with "/" but NOT a file path)
		// Slash commands are at the start of the line and don't contain path separators after the first /
		const isSlashCommand = prefix.startsWith("/") && beforePrefix.trim() === "" && !prefix.slice(1).includes("/");
		if (isSlashCommand) {
			// This is a command name completion
			const newLine = `${beforePrefix}/${item.value} ${adjustedAfterCursor}`;
			const newLines = [...lines];
			newLines[cursorLine] = newLine;

			return {
				lines: newLines,
				cursorLine,
				cursorCol: beforePrefix.length + item.value.length + 2, // +2 for "/" and space
			};
		}

		// Check if we're completing a file attachment (prefix starts with "@")
		if (prefix.startsWith("@")) {
			// This is a file attachment completion
			// Don't add space after directories so user can continue autocompleting
			const isDirectory = item.label.endsWith("/");
			const suffix = isDirectory ? "" : " ";
			const newLine = `${beforePrefix + item.value}${suffix}${adjustedAfterCursor}`;
			const newLines = [...lines];
			newLines[cursorLine] = newLine;

			const hasTrailingQuote = item.value.endsWith('"');
			const cursorOffset = isDirectory && hasTrailingQuote ? item.value.length - 1 : item.value.length;

			return {
				lines: newLines,
				cursorLine,
				cursorCol: beforePrefix.length + cursorOffset + suffix.length,
			};
		}

		// Check if we're in a slash command context (beforePrefix contains "/command ")
		const textBeforeCursor = currentLine.slice(0, cursorCol);
		if (textBeforeCursor.includes("/") && textBeforeCursor.includes(" ")) {
			// This is likely a command argument completion
			const newLine = beforePrefix + item.value + adjustedAfterCursor;
			const newLines = [...lines];
			newLines[cursorLine] = newLine;

			const isDirectory = item.label.endsWith("/");
			const hasTrailingQuote = item.value.endsWith('"');
			const cursorOffset = isDirectory && hasTrailingQuote ? item.value.length - 1 : item.value.length;

			return {
				lines: newLines,
				cursorLine,
				cursorCol: beforePrefix.length + cursorOffset,
			};
		}

		// For file paths, complete the path
		const newLine = beforePrefix + item.value + adjustedAfterCursor;
		const newLines = [...lines];
		newLines[cursorLine] = newLine;

		const isDirectory = item.label.endsWith("/");
		const hasTrailingQuote = item.value.endsWith('"');
		const cursorOffset = isDirectory && hasTrailingQuote ? item.value.length - 1 : item.value.length;

		return {
			lines: newLines,
			cursorLine,
			cursorCol: beforePrefix.length + cursorOffset,
		};
	}

	// Extract @ prefix for fuzzy file suggestions
	private extractAtPrefixes(text: string): string[] {
		const quotedPrefix = extractQuotedPrefix(text);
		if (quotedPrefix?.startsWith('@"')) {
			return [quotedPrefix];
		}
		return pathPrefixCandidates(text).filter((prefix) => prefix.startsWith("@"));
	}

	// Extract path-like prefixes from the text before cursor
	private extractPathPrefixes(text: string, forceExtract: boolean = false): string[] {
		const quotedPrefix = extractQuotedPrefix(text);
		if (quotedPrefix) {
			return [quotedPrefix];
		}

		return pathPrefixCandidates(text).filter((pathPrefix) => {
			if (forceExtract) return true;
			if (pathPrefix.includes("/") || pathPrefix.startsWith(".") || pathPrefix.startsWith("~/")) {
				return true;
			}
			return pathPrefix === "" && text !== "" && tokenStartRegex.test(text);
		});
	}

	// Expand home directory (~/) to actual home path
	private expandHomePath(path: string): string {
		if (path.startsWith("~/") || (path.startsWith("~\\") && sep === "\\")) {
			const expandedPath = join(homedir(), path.slice(2));
			// Preserve trailing slash if original path had one
			return path.endsWith("/") && !expandedPath.endsWith("/") ? `${expandedPath}/` : expandedPath;
		} else if (path === "~") {
			return homedir();
		}
		return path;
	}

	private searchRoots(): string[] {
		const seen = new Set<string>();
		const roots: string[] = [];
		for (const root of [this.basePath, ...this.additionalBasePaths]) {
			const key = toDisplayPath(root);
			if (seen.has(key)) continue;
			seen.add(key);
			roots.push(root);
		}
		return roots;
	}

	private resolveScopedFuzzyQuery(
		rawQuery: string,
	):
		| { kind: "relative"; displayBase: string; query: string }
		| { kind: "absolute"; baseDir: string; displayBase: string; query: string }
		| null {
		const normalizedQuery = toDisplayPath(rawQuery);
		const slashIndex = normalizedQuery.lastIndexOf("/");
		if (slashIndex === -1) {
			return null;
		}

		const displayBase = normalizedQuery.slice(0, slashIndex + 1);
		const query = normalizedQuery.slice(slashIndex + 1);

		// Absolute (~/, /) scopes resolve to a single existing directory and do
		// not fan out across additional roots. Relative scopes are expanded per
		// search root by the caller.
		if (displayBase.startsWith("~/") || isAbsolute(displayBase)) {
			const baseDir = displayBase.startsWith("~/") ? this.expandHomePath(displayBase) : displayBase;
			try {
				if (!statSync(baseDir).isDirectory()) {
					return null;
				}
			} catch {
				return null;
			}
			return { kind: "absolute", baseDir, displayBase, query };
		}

		return { kind: "relative", displayBase, query };
	}

	private scopedPathForDisplay(displayBase: string, relativePath: string): string {
		const normalizedRelativePath = toDisplayPath(relativePath);
		if (displayBase === "/") {
			return `/${normalizedRelativePath}`;
		}
		return `${toDisplayPath(displayBase)}${normalizedRelativePath}`;
	}

	// Get file/directory suggestions for a given path prefix
	private getFileSuggestions(prefix: string): AutocompleteItem[] {
		try {
			let searchDir: string;
			let searchPrefix: string;
			const { rawPrefix, isAtPrefix, isQuotedPrefix } = parsePathPrefix(prefix);
			let expandedPrefix = rawPrefix;

			// Handle home directory expansion
			if (expandedPrefix.startsWith("~")) {
				expandedPrefix = this.expandHomePath(expandedPrefix);
			}

			const isRootPrefix =
				rawPrefix === "" ||
				rawPrefix === "./" ||
				rawPrefix === "../" ||
				rawPrefix === "~" ||
				rawPrefix === "~/" ||
				rawPrefix === "/" ||
				(isAtPrefix && rawPrefix === "");

			if (isRootPrefix) {
				// Complete from specified position
				if (rawPrefix.startsWith("~") || isAbsolute(expandedPrefix)) {
					searchDir = expandedPrefix;
				} else {
					searchDir = join(this.basePath, expandedPrefix);
				}
				searchPrefix = "";
			} else if (endsWithPathSeparator(rawPrefix)) {
				// If prefix ends with /, show contents of that directory
				if (rawPrefix.startsWith("~") || isAbsolute(expandedPrefix)) {
					searchDir = expandedPrefix;
				} else {
					searchDir = join(this.basePath, expandedPrefix);
				}
				searchPrefix = "";
			} else {
				// Split into directory and file prefix
				const dir = dirname(expandedPrefix);
				const file = basename(expandedPrefix);
				if (rawPrefix.startsWith("~") || isAbsolute(expandedPrefix)) {
					searchDir = dir;
				} else {
					searchDir = join(this.basePath, dir);
				}
				searchPrefix = file;
			}

			const entries = readdirSync(searchDir, { withFileTypes: true });
			const suggestions: AutocompleteItem[] = [];

			for (const entry of entries) {
				if (!entry.name.toLowerCase().startsWith(searchPrefix.toLowerCase())) {
					continue;
				}

				// Check if entry is a directory (or a symlink pointing to a directory)
				let isDirectory = entry.isDirectory();
				if (!isDirectory && entry.isSymbolicLink()) {
					try {
						const fullPath = join(searchDir, entry.name);
						isDirectory = statSync(fullPath).isDirectory();
					} catch {
						// Broken symlink or permission error - treat as file
					}
				}

				let relativePath: string;
				const name = entry.name;
				const displayPrefix = rawPrefix;

				if (endsWithPathSeparator(displayPrefix)) {
					// If prefix ends with /, append entry to the prefix
					relativePath = displayPrefix + name;
				} else if (displayPrefix.includes("/") || displayPrefix.includes("\\")) {
					// Preserve ~/ format for home directory paths
					if (displayPrefix.startsWith("~/")) {
						const homeRelativeDir = displayPrefix.slice(2); // Remove ~/
						const dir = dirname(homeRelativeDir);
						relativePath = `~/${dir === "." ? name : join(dir, name)}`;
					} else if (displayPrefix.startsWith("/")) {
						// Absolute path - construct properly
						const dir = dirname(displayPrefix);
						if (dir === "/") {
							relativePath = `/${name}`;
						} else {
							relativePath = `${dir}/${name}`;
						}
					} else {
						relativePath = join(dirname(displayPrefix), name);
						// path.join normalizes away ./ prefix, preserve it
						if (displayPrefix.startsWith("./") && !relativePath.startsWith("./")) {
							relativePath = `./${relativePath}`;
						}
					}
				} else {
					// For standalone entries, preserve ~/ if original prefix was ~/
					if (displayPrefix.startsWith("~")) {
						relativePath = `~/${name}`;
					} else {
						relativePath = name;
					}
				}

				relativePath = toDisplayPath(relativePath);
				const pathValue = isDirectory ? `${relativePath}/` : relativePath;
				const value = buildCompletionValue(pathValue, {
					isDirectory,
					isAtPrefix,
					isQuotedPrefix,
				});

				suggestions.push({
					value,
					label: name + (isDirectory ? "/" : ""),
				});
			}

			// Sort directories first, then alphabetically
			suggestions.sort((a, b) => {
				const aIsDir = a.label.endsWith("/");
				const bIsDir = b.label.endsWith("/");
				if (aIsDir && !bIsDir) return -1;
				if (!aIsDir && bIsDir) return 1;
				return a.label.localeCompare(b.label);
			});

			return suggestions;
		} catch (_e) {
			// Directory doesn't exist or not accessible
			return [];
		}
	}

	// Score an entry against the query (higher = better match)
	// isDirectory adds bonus to prioritize folders
	private scoreEntry(filePath: string, query: string, isDirectory: boolean): number {
		const fileName = basename(filePath);
		const lowerFileName = fileName.toLowerCase();
		const lowerQuery = query.toLowerCase();

		let score = 0;

		// Exact filename match (highest)
		if (lowerFileName === lowerQuery) score = 100;
		// Filename starts with query
		else if (lowerFileName.startsWith(lowerQuery)) score = 80;
		// Substring match in filename
		else if (lowerFileName.includes(lowerQuery)) score = 50;
		// Substring match in full path
		else if (filePath.toLowerCase().includes(lowerQuery)) score = 30;

		// Directories get a bonus to appear first
		if (isDirectory && score > 0) score += 10;

		if (this.ignoreCase && query && score >= 30) {
			const exactCaseMatch = score >= 50 ? fileName.includes(query) : filePath.includes(query);
			if (exactCaseMatch) score += 5;
		}

		return score;
	}

	private async getBaseDirSuggestions(
		baseDir: string,
		query: string,
		signal: AbortSignal,
	): Promise<Array<{ path: string; isDirectory: boolean }>> {
		if (!this.fdPath || signal.aborted) {
			return [];
		}

		return await walkDirectoryWithFd(baseDir, this.fdPath, query, 100, signal, 1, false, this.ignoreCase);
	}

	// Fuzzy file search using fd (fast, respects .gitignore). Fans out across
	// every search root (cwd + additional dirs) so `@` completion covers all
	// roots while still pushing the query down to fd.
	private async getFuzzyFileSuggestions(
		query: string,
		options: { isQuotedPrefix: boolean; signal: AbortSignal },
	): Promise<AutocompleteItem[]> {
		const fdPath = this.fdPath;
		if (!fdPath || options.signal.aborted) {
			return [];
		}

		try {
			const scoped = this.resolveScopedFuzzyQuery(query);

			type RootTarget = {
				baseDir: string;
				pathRoot: string;
				displayBase: string;
				fdQuery: string;
				isAdditional: boolean;
				absolute: boolean;
			};
			const targets: RootTarget[] = [];

			const pushFullPathTarget = (root: string) => {
				// Whole-tree search for this root using the original query (which
				// contains "/", so fd runs in --full-path mode).
				targets.push({
					baseDir: root,
					pathRoot: root,
					displayBase: "",
					fdQuery: query,
					isAdditional: root !== this.basePath,
					absolute: false,
				});
			};

			if (scoped?.kind === "absolute") {
				targets.push({
					baseDir: scoped.baseDir,
					pathRoot: scoped.baseDir,
					displayBase: scoped.displayBase,
					fdQuery: scoped.query,
					isAdditional: false,
					absolute: true,
				});
			} else if (scoped?.kind === "relative") {
				for (const root of this.searchRoots()) {
					const baseDir = join(root, scoped.displayBase);
					let isDir = false;
					try {
						isDir = statSync(baseDir).isDirectory();
					} catch {
						isDir = false;
					}
					if (isDir) {
						targets.push({
							baseDir,
							pathRoot: root,
							displayBase: scoped.displayBase,
							fdQuery: scoped.query,
							isAdditional: root !== this.basePath,
							absolute: false,
						});
					} else {
						// This root does not have the scoped directory. Fall back to a
						// per-root full-path search so another root having the prefix
						// does not hide matches that only exist under this root.
						pushFullPathTarget(root);
					}
				}
			} else {
				for (const root of this.searchRoots()) {
					pushFullPathTarget(root);
				}
			}

			if (targets.length === 0) {
				return [];
			}

			const perRoot = await Promise.all(
				targets.map(async (target) => {
					const baseDirEntries = await this.getBaseDirSuggestions(target.baseDir, target.fdQuery, options.signal);
					const recursiveEntries = await walkDirectoryWithFd(
						target.baseDir,
						fdPath,
						target.fdQuery,
						100,
						options.signal,
						undefined,
						false,
						this.ignoreCase,
					);
					const seenPaths = new Set(baseDirEntries.map((entry) => entry.path));
					const entries = [
						...baseDirEntries,
						...recursiveEntries.filter((entry) => {
							if (seenPaths.has(entry.path)) return false;
							seenPaths.add(entry.path);
							return true;
						}),
					];
					return entries.map((entry) => ({ entry, target }));
				}),
			);
			if (options.signal.aborted) {
				return [];
			}

			type Scored = {
				path: string;
				isDirectory: boolean;
				ignored: boolean;
				score: number;
				target: RootTarget;
				absPath: string;
			};
			const bestByAbs = new Map<string, Scored>();
			const collect = (groups: typeof perRoot, ignored: boolean) => {
				for (const group of groups) {
					for (const { entry, target } of group) {
						const score = target.fdQuery ? this.scoreEntry(entry.path, target.fdQuery, entry.isDirectory) : 1;
						if (score <= 0) continue;
						const pathWithoutSlash = entry.isDirectory ? entry.path.slice(0, -1) : entry.path;
						const absPath = target.absolute
							? toDisplayPath(join(target.displayBase, pathWithoutSlash))
							: toDisplayPath(join(target.pathRoot, target.displayBase, pathWithoutSlash));
						const existing = bestByAbs.get(absPath);
						if (!existing || (existing.ignored === ignored && score > existing.score) || (existing.ignored && !ignored)) {
							bestByAbs.set(absPath, {
								path: entry.path,
								isDirectory: entry.isDirectory,
								ignored,
								score,
								target,
								absPath,
							});
						}
					}
				}
			};
			collect(perRoot, false);
			const highestScoreMatches = [...bestByAbs.values()].filter((item) => item.score >= 110).length;
			const canSkipIgnored = bestByAbs.size >= 20 && highestScoreMatches >= 20;
			if (this.includeGitignoredFiles && !canSkipIgnored && !options.signal.aborted) {
				const ignoredPerRoot = await Promise.all(
					targets.map(async (target) => {
						const entries = await walkDirectoryWithFd(
							target.baseDir,
							fdPath,
							target.fdQuery,
							100,
							options.signal,
							undefined,
							true,
							this.ignoreCase,
						);
						return entries.map((entry) => ({ entry, target }));
					}),
				);
				collect(ignoredPerRoot, true);
			}
			if (options.signal.aborted) {
				return [];
			}

			const scored = [...bestByAbs.values()];
			scored.sort((a, b) => {
				const scoreDiff = b.score - a.score;
				if (scoreDiff !== 0) return scoreDiff;
				if (a.ignored !== b.ignored) return Number(a.ignored) - Number(b.ignored);

				const aDepth = toDisplayPath(a.path).split("/").filter(Boolean).length;
				const bDepth = toDisplayPath(b.path).split("/").filter(Boolean).length;
				const depthDiff = aDepth - bDepth;
				if (depthDiff !== 0) return depthDiff;

				const lengthDiff = a.path.length - b.path.length;
				if (lengthDiff !== 0) return lengthDiff;

				return a.path.localeCompare(b.path);
			});
			const topEntries = scored.slice(0, 20);

			const suggestions: AutocompleteItem[] = [];
			for (const item of topEntries) {
				const pathWithoutSlash = item.isDirectory ? item.path.slice(0, -1) : item.path;
				const entryName = basename(pathWithoutSlash);
				let displayPath: string;
				if (item.target.absolute) {
					displayPath = this.scopedPathForDisplay(item.target.displayBase, pathWithoutSlash);
				} else if (item.target.isAdditional) {
					displayPath = item.absPath;
				} else {
					displayPath = item.target.displayBase
						? this.scopedPathForDisplay(item.target.displayBase, pathWithoutSlash)
						: pathWithoutSlash;
				}
				const completionPath = item.isDirectory ? `${displayPath}/` : displayPath;
				const value = buildCompletionValue(completionPath, {
					isDirectory: item.isDirectory,
					isAtPrefix: true,
					isQuotedPrefix: options.isQuotedPrefix,
				});

				suggestions.push({
					value,
					label: entryName + (item.isDirectory ? "/" : ""),
					description: displayPath,
				});
			}

			return suggestions;
		} catch {
			return [];
		}
	}

	// Check if we should trigger file completion (called on Tab key)
	shouldTriggerFileCompletion(lines: string[], cursorLine: number, cursorCol: number): boolean {
		const currentLine = lines[cursorLine] || "";
		const textBeforeCursor = currentLine.slice(0, cursorCol);

		// Don't trigger if we're typing a slash command at the start of the line
		if (textBeforeCursor.trim().startsWith("/") && !textBeforeCursor.trim().includes(" ")) {
			return false;
		}

		return true;
	}
}
