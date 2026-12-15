import { type Terminal, type TuiAltScreenOptions, TuiDomScreen } from "../src/index.ts";

export * from "../src/index.ts";

export class TuiAltScreen extends TuiDomScreen {
	constructor(
		terminal: Terminal,
		showHardwareCursor?: boolean,
		_logDirectory?: string,
		options: TuiAltScreenOptions = {},
	) {
		super(terminal, options);
		if (showHardwareCursor !== undefined) this.setShowHardwareCursor(showHardwareCursor);
	}
}
