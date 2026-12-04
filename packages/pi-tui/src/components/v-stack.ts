import { allocateStackSizes, Stack, type StackChild, type StackOptions, visibleStackEntries } from "./stack.ts";

export class VStack extends Stack {
	protected readonly layoutType = "vstack" as const;

	constructor(children: StackChild[] = [], options: StackOptions = {}) {
		super(children, options);
	}

	override render(width: number): string[] {
		const viewport = { width: Math.max(1, width), height: Number.MAX_SAFE_INTEGER };
		const entries = visibleStackEntries(this.entries, viewport);
		const rendered = entries.map((entry) => entry.component.render(viewport.width));
		const sizes = allocateStackSizes(
			entries,
			rendered.map((lines) => lines.length),
			undefined,
			this.gap,
		);
		const parts: string[][] = [];
		const lines: string[] = [];
		for (let index = 0; index < entries.length; index++) {
			const part = rendered[index]!.slice(0, sizes[index]);
			for (let padding = part.length; padding < sizes[index]!; padding++) part.push("");
			if (index < entries.length - 1) {
				for (let gap = 0; gap < this.gap; gap++) part.push("");
			}
			parts.push(part);
			lines.push(...part);
		}
		this.childLines = {
			width: viewport.width,
			children: entries.map((entry) => entry.component),
			parts,
			lines,
		};
		return lines;
	}
}

export type { StackChild, StackEntry, StackEntryOptions, StackOptions } from "./stack.ts";
