import { VirtualTerminal } from "./virtual-terminal.ts";

/** Whether each cell shows text: a space shows none, and the second cell of a wide character shows its half of it. */
async function textCells(terminal: VirtualTerminal, data: string): Promise<boolean[]> {
	terminal.write(data);
	await terminal.flush();
	const cells: boolean[] = [];
	for (let y = 0; y < terminal.rows; y++) {
		for (let x = 0; x < terminal.columns; x++) cells.push(terminal.getCell(x, y).chars !== " ");
	}
	return cells;
}

/**
 * The cells that show text before `output`, after it, and at each point within it, on a terminal that has shown
 * `before` and shows what it has of the output after any one of its characters.
 */
async function textWithin(columns: number, rows: number, before: string, output: string) {
	const whole = new VirtualTerminal(columns, rows, { matchVisibleWidth: true });
	const was = await textCells(whole, before);
	const becomes = await textCells(whole, output);
	const terminal = new VirtualTerminal(columns, rows, { matchVisibleWidth: true });
	await textCells(terminal, before);
	const within: boolean[][] = [];
	for (const char of output) within.push(await textCells(terminal, char));
	return { was, becomes, within };
}

/** The cells, as "column,row", that show text before and after `output` and none at some point within it. */
export async function blankedCells(columns: number, rows: number, before: string, output: string): Promise<string[]> {
	const { was, becomes, within } = await textWithin(columns, rows, before, output);
	const cells = new Set<number>();
	for (const now of within) {
		now.forEach((hasText, cell) => {
			if (!hasText && was[cell] && becomes[cell]) cells.add(cell);
		});
	}
	return [...cells].map((cell) => `${cell % columns},${Math.floor(cell / columns)}`);
}

/** The most rows that show text before and after `output` and none in any cell at one point within it. */
export async function mostBlankRows(columns: number, rows: number, before: string, output: string): Promise<number> {
	const { was, becomes, within } = await textWithin(columns, rows, before, output);
	const hasText = (cells: boolean[], y: number) => cells.slice(y * columns, (y + 1) * columns).includes(true);
	const all = Array.from({ length: rows }, (_, y) => y);
	return Math.max(
		0,
		...within.map((now) => all.filter((y) => hasText(was, y) && hasText(becomes, y) && !hasText(now, y)).length),
	);
}
