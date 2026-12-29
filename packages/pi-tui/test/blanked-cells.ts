import { VirtualTerminal, type VirtualTerminalCell } from "./virtual-terminal.ts";

export interface CellPosition {
	readonly column: number;
	readonly row: number;
}

function showsText(cell: VirtualTerminalCell): boolean {
	return cell.chars !== " ";
}

async function textCellsAfter(terminal: VirtualTerminal, data: string): Promise<boolean[]> {
	terminal.write(data);
	await terminal.flush();
	const cells: boolean[] = [];
	for (let y = 0; y < terminal.rows; y++) {
		for (let x = 0; x < terminal.columns; x++) cells.push(showsText(terminal.getCell(x, y)));
	}
	return cells;
}

async function textCellsAroundEachCharacter(columns: number, rows: number, before: string, output: string) {
	const whole = new VirtualTerminal(columns, rows, { matchVisibleWidth: true });
	const beforeOutput = await textCellsAfter(whole, before);
	const afterOutput = await textCellsAfter(whole, output);
	const terminal = new VirtualTerminal(columns, rows, { matchVisibleWidth: true });
	await textCellsAfter(terminal, before);
	const afterEachCharacter: boolean[][] = [];
	for (const char of output) afterEachCharacter.push(await textCellsAfter(terminal, char));
	return { beforeOutput, afterOutput, afterEachCharacter };
}

export async function cellsBlankWithinOutput(
	columns: number,
	rows: number,
	before: string,
	output: string,
): Promise<CellPosition[]> {
	const { beforeOutput, afterOutput, afterEachCharacter } = await textCellsAroundEachCharacter(
		columns,
		rows,
		before,
		output,
	);
	const cells = new Set<number>();
	for (const shown of afterEachCharacter) {
		shown.forEach((hasText, cell) => {
			if (!hasText && beforeOutput[cell] && afterOutput[cell]) cells.add(cell);
		});
	}
	return [...cells].map((cell) => ({ column: cell % columns, row: Math.floor(cell / columns) }));
}

export async function mostRowsBlankAtOnce(columns: number, rows: number, before: string, output: string): Promise<number> {
	const { beforeOutput, afterOutput, afterEachCharacter } = await textCellsAroundEachCharacter(
		columns,
		rows,
		before,
		output,
	);
	const hasText = (cells: boolean[], y: number) => cells.slice(y * columns, (y + 1) * columns).includes(true);
	const all = Array.from({ length: rows }, (_, y) => y);
	return Math.max(
		0,
		...afterEachCharacter.map(
			(shown) => all.filter((y) => hasText(beforeOutput, y) && hasText(afterOutput, y) && !hasText(shown, y)).length,
		),
	);
}
