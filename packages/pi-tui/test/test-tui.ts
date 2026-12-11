import type { TuiDocument } from "../src/dom/document.ts";
import { TuiDomScreen, type TuiDomScreenOptions } from "../src/tui-dom-screen.ts";
import { VirtualTerminal, type VirtualTerminalCell } from "./virtual-terminal.ts";

class RecordingTerminal extends VirtualTerminal {
	readonly writes: string[] = [];

	override write(data: string): void {
		this.writes.push(data);
		super.write(data);
	}
}

export class TestTui {
	readonly terminal: RecordingTerminal;
	readonly host: TuiDomScreen;
	readonly document: TuiDocument;

	constructor(columns: number, rows: number, options: TuiDomScreenOptions = {}) {
		this.terminal = new RecordingTerminal(columns, rows, { matchVisibleWidth: true });
		this.host = new TuiDomScreen(this.terminal, options);
		this.document = this.host.document;
	}

	get writes(): readonly string[] {
		return this.terminal.writes;
	}

	async start(): Promise<void> {
		this.host.start();
		await this.flush();
	}

	stop(): void {
		this.host.stop();
	}

	async flush(): Promise<void> {
		await this.terminal.waitForRender();
	}

	async resize(columns: number, rows: number): Promise<void> {
		this.terminal.resize(columns, rows);
		await this.flush();
	}

	screen(): string[] {
		return this.terminal.getViewport().map((line) => line.trimEnd());
	}

	cell(x: number, y: number): VirtualTerminalCell {
		return this.terminal.getCell(x, y);
	}
}
