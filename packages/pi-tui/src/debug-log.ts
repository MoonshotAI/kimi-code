import * as fs from "node:fs";
import * as path from "node:path";

/** A debug log stops accepting writes once it reaches this size. */
const MAX_DEBUG_LOG_BYTES = 8 * 1024 * 1024;

/**
 * Append-only debug log that keeps one open file handle and stops writing once
 * the file reaches `maxBytes`, so a long session cannot fill the disk and does
 * not pay an open/close (plus a mkdir) per write.
 */
export class CappedDebugLog {
	private readonly filePath: string;
	private readonly maxBytes: number;
	private handle: number | undefined;
	private bytes = 0;
	private disabled = false;

	constructor(filePath: string, maxBytes: number = MAX_DEBUG_LOG_BYTES) {
		this.filePath = filePath;
		this.maxBytes = maxBytes;
	}

	append(data: string): void {
		if (this.disabled || data.length === 0) return;
		try {
			if (this.handle === undefined) {
				fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
				this.bytes = fs.existsSync(this.filePath) ? fs.statSync(this.filePath).size : 0;
				this.handle = fs.openSync(this.filePath, "a");
			}
			if (this.bytes >= this.maxBytes) {
				this.disabled = true;
				return;
			}
			this.bytes += fs.writeSync(this.handle, data);
		} catch {
			// Debug logging must never break a render or a terminal write.
			this.disabled = true;
		}
	}
}
