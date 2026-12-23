import assert from "node:assert";
import { performance } from "node:perf_hooks";
import { Chalk } from "chalk";
import { Marked } from "marked";
import { Markdown, type MarkdownTheme } from "../src/components/markdown.ts";
import { DOM_ELEMENT } from "../src/dom/ansi-component-element.ts";
import { parseAnsiLine } from "../src/dom/ansi-line.ts";
import { CellBuffer } from "../src/dom/cell-buffer.ts";
import { paintDocument, TuiDocument } from "../src/dom/document.ts";
import { ScrollView } from "../src/dom/element.ts";
import { layoutDocument } from "../src/dom/layout.ts";
import { setCapabilities } from "../src/terminal-image.ts";

/**
 * Markdown emitter benchmark: a long message streamed into a viewport, built as elements and as lines of text.
 *
 * One sample is the mean time of one frame of a scenario, which appends to the message and then shows it:
 * "elements" updates the element tree, lays out the document and paints the viewport; "lines" calls render(width)
 * and writes the lines it returns into the same viewport, as the hosts that draw lines of text do.
 *
 * Run from the repository root:
 *   node --experimental-strip-types packages/pi-tui/test/markdown-elements-bench.ts
 */

const COLUMNS = 80;
const ROWS = 50;
const LINES = 2_000;
const ROUNDS = 7;
const FRAMES = 100;
const WARMUP_FRAMES = 60;

const WORDS = ["the", "emitter", "wraps", "text", "between", "tokens", "and", "keeps", "styles", "for", "selection"];
const CJK = "中文段落包含全角标点。还有更多的文字，测试折行行为！";

function random(seed: number): () => number {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
		return state / 0x80000000;
	};
}

function sentence(next: () => number, words: number): string {
	const parts: string[] = [];
	for (let index = 0; index < words; index++) {
		const word = WORDS[Math.floor(next() * WORDS.length)]!;
		const kind = Math.floor(next() * 10);
		if (kind === 0) parts.push(`**${word}**`);
		else if (kind === 1) parts.push(`\`${word}\``);
		else if (kind === 2) parts.push(`[${word}](https://example.com/${word})`);
		else if (kind === 3) parts.push(CJK.slice(0, 6 + Math.floor(next() * 12)));
		else parts.push(word);
	}
	return parts.join(" ");
}

/** A message of about `lines` rows of the shapes a coding agent writes. */
function message(lines: number): string {
	const next = random(20261213);
	const blocks: string[] = ["# Report", ""];
	let rows = 2;
	while (rows < lines) {
		const kind = Math.floor(next() * 10);
		if (kind < 4) {
			blocks.push(sentence(next, 20 + Math.floor(next() * 40)), "");
			rows += 4;
		} else if (kind < 6) {
			for (let item = 0; item < 3 + Math.floor(next() * 4); item++) {
				blocks.push(`- ${sentence(next, 8)}`);
				if (next() < 0.3) blocks.push(`    - ${sentence(next, 6)}`);
				rows++;
			}
			blocks.push("");
			rows++;
		} else if (kind < 8) {
			blocks.push("```ts");
			for (let line = 0; line < 4 + Math.floor(next() * 10); line++) {
				blocks.push(`const ${WORDS[Math.floor(next() * WORDS.length)]} = "${sentence(next, 4)}";`);
				rows++;
			}
			blocks.push("```", "");
			rows += 3;
		} else if (kind < 9) {
			blocks.push("| name | value |", "|---|---|");
			for (let row = 0; row < 3; row++) {
				blocks.push(`| ${sentence(next, 2)} | ${sentence(next, 3)} |`);
			}
			blocks.push("");
			rows += 8;
		} else {
			blocks.push(`> ${sentence(next, 12)}`, "");
			rows += 3;
		}
	}
	return blocks.join("\n");
}

function theme(): MarkdownTheme {
	const chalk = new Chalk({ level: 3 });
	return {
		heading: (text) => chalk.bold.hex("#E0E0E0")(text.replace(/^((?:\x1b\[[0-9;]*m)*)#{1,6}[ \t]+/, "$1")),
		link: (text) => chalk.hex("#4FA8FF")(text),
		linkUrl: (text) => chalk.hex("#6B6B6B")(text),
		code: (text) => chalk.hex("#4FA8FF")(text),
		codeBlock: (text) => text,
		codeBlockBorder: (text) => chalk.hex("#6B6B6B")(text),
		quote: (text) => chalk.hex("#888888")(text),
		quoteBorder: (text) => chalk.hex("#888888")(text),
		hr: (text) => chalk.hex("#5A5A5A")(text),
		listBullet: (text) => chalk.hex("#E0E0E0")(text.replace(/^-/, "•")),
		bold: (text) => chalk.bold(text),
		italic: (text) => chalk.italic(text),
		strikethrough: (text) => chalk.strikethrough(text),
		underline: (text) => chalk.underline(text),
		highlightCode: (code) =>
			code.split("\n").map((line) => line.replace(/\b(const|let|function|return)\b/g, (word) => chalk.hex("#5BC0BE")(word))),
	};
}

function median(values: readonly number[]): number {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

interface Emitter {
	readonly show: () => void;
	readonly screen: () => string;
}

function elementEmitter(markdown: Markdown, buffer: CellBuffer): Emitter {
	const document = new TuiDocument({ requestRender: () => {} });
	const view = new ScrollView();
	Object.assign(view.style, { flexBasis: 0, flexGrow: 1 });
	view.append(markdown[DOM_ELEMENT]());
	document.root.append(view);
	return {
		show: () => {
			markdown[DOM_ELEMENT]();
			view.scrollTop = Number.MAX_SAFE_INTEGER;
			layoutDocument(document, COLUMNS, ROWS);
			buffer.clear();
			paintDocument(document, buffer);
		},
		screen: () => Array.from({ length: ROWS }, (_, y) => buffer.rowText(y).trimEnd()).join("\n"),
	};
}

/** The lexer pass both emitters run on every frame, without the Markdown component's own extensions. */
function parseEmitter(text: () => string): Emitter {
	const parser = new Marked();
	return {
		show: () => {
			parser.lexer(text());
		},
		screen: () => "",
	};
}

function lineEmitter(markdown: Markdown, buffer: CellBuffer): Emitter {
	return {
		show: () => {
			const lines = markdown.render(COLUMNS);
			buffer.clear();
			lines.slice(Math.max(0, lines.length - ROWS)).forEach((line, y) => {
				buffer.writeLine(parseAnsiLine(line), 0, y, 0, COLUMNS);
			});
		},
		screen: () => Array.from({ length: ROWS }, (_, y) => buffer.rowText(y).trimEnd()).join("\n"),
	};
}

function main(): void {
	setCapabilities({ images: null, trueColor: true, hyperlinks: true });
	const text = message(LINES);
	const start = text.slice(0, text.lastIndexOf("\n", text.length - 600));
	const appended = text.slice(start.length);
	const markdowns = { elements: new Markdown(start, 0, 0, theme()), lines: new Markdown(start, 0, 0, theme()) };
	const buffers = { elements: new CellBuffer(COLUMNS, ROWS), lines: new CellBuffer(COLUMNS, ROWS) };
	let streamed = start;
	const emitters: Record<string, Emitter> = {
		elements: elementEmitter(markdowns.elements, buffers.elements),
		lines: lineEmitter(markdowns.lines, buffers.lines),
		parse: parseEmitter(() => streamed),
	};

	const firstFrames = new Map<string, number>();
	for (const [name, emitter] of Object.entries(emitters)) {
		const began = performance.now();
		emitter.show();
		firstFrames.set(name, performance.now() - began);
	}
	const rendered = markdowns.lines.render(COLUMNS);

	const stream = (name: string, index: number): void => {
		streamed = start + appended.slice(0, 1 + (index % appended.length));
		markdowns[name as keyof typeof markdowns]?.setText(streamed);
	};
	for (const name of Object.keys(emitters)) {
		for (let index = 0; index < WARMUP_FRAMES; index++) {
			stream(name, index);
			emitters[name]!.show();
		}
	}

	const rounds = new Map<string, number[]>();
	for (let round = 0; round < ROUNDS; round++) {
		for (const name of Object.keys(emitters)) {
			const emitter = emitters[name]!;
			let elapsed = 0;
			for (let index = 0; index < FRAMES; index++) {
				stream(name, index);
				const began = performance.now();
				emitter.show();
				elapsed += performance.now() - began;
			}
			rounds.set(name, [...(rounds.get(name) ?? []), elapsed / FRAMES]);
		}
		assert.strictEqual(
			emitters["elements"]!.screen(),
			emitters["lines"]!.screen(),
			"both emitters end the round showing the same screen",
		);
	}

	const fmt = (value: number) => value.toFixed(3);
	console.log(
		`node ${process.version}, viewport ${COLUMNS}x${ROWS}, message ${rendered.length} rows / ${text.length} characters, ${FRAMES} frames x ${ROUNDS} rounds`,
	);
	for (const [name, values] of rounds) {
		console.log(
			`${name.padEnd(9)} ${fmt(median(values))} ms/frame (round means ${fmt(Math.min(...values))}-${fmt(Math.max(...values))}), first frame ${fmt(firstFrames.get(name)!)} ms`,
		);
	}
}

main();
