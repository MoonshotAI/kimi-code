import type { TuiDocument } from "../src/dom/document.ts";
import type { TuiStopOptions } from "../src/tui.ts";
import { TuiDomScreen, type TuiDomScreenOptions } from "../src/tui-dom-screen.ts";
import { VirtualTerminal, type VirtualTerminalCell } from "./virtual-terminal.ts";

export class RecordingTerminal extends VirtualTerminal {
	readonly writes: string[] = [];

	override write(data: string): void {
		// On Windows the TUI enables mouse tracking again 50ms and 200ms after it starts, between any two frames.
		const repeatsMouseTracking = data.startsWith("\x1b[?1000h") && this.writes.includes(data);
		if (!repeatsMouseTracking) this.writes.push(data);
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

	stop(options?: TuiStopOptions): void {
		this.host.stop(options);
	}

	async flush(): Promise<void> {
		await this.terminal.waitForRender();
	}

	async draw(): Promise<string[]> {
		this.host.renderNow();
		await this.terminal.flush();
		return this.screen();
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
