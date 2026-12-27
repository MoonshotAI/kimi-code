/**
 * Ring buffer for Emacs-style kill/yank operations.
 *
 * Tracks killed (deleted) text entries. Consecutive kills can accumulate
 * into a single entry. Supports yank (paste most recent) and yank-pop
 * (cycle through older entries).
 */
export class KillRing<Entry> {
	private readonly ring: Entry[] = [];
	private readonly join: (first: Entry, second: Entry) => Entry;

	/** @param join - Merges two entries that accumulate, given in the order their text stood in */
	constructor(join: (first: Entry, second: Entry) => Entry) {
		this.join = join;
	}

	/**
	 * Add an entry to the kill ring.
	 *
	 * @param entry - The killed text to add
	 * @param opts - Push options
	 * @param opts.prepend - If accumulating, prepend (backward deletion) or append (forward deletion)
	 * @param opts.accumulate - Merge with the most recent entry instead of creating a new one
	 */
	push(entry: Entry, opts: { prepend: boolean; accumulate?: boolean }): void {
		if (!entry) return;

		if (opts.accumulate && this.ring.length > 0) {
			const last = this.ring.pop()!;
			this.ring.push(opts.prepend ? this.join(entry, last) : this.join(last, entry));
		} else {
			this.ring.push(entry);
		}
	}

	/** Get most recent entry without modifying the ring. */
	peek(): Entry | undefined {
		return this.ring.length > 0 ? this.ring[this.ring.length - 1] : undefined;
	}

	/** Move last entry to front (for yank-pop cycling). */
	rotate(): void {
		if (this.ring.length > 1) {
			const last = this.ring.pop()!;
			this.ring.unshift(last);
		}
	}

	get length(): number {
		return this.ring.length;
	}
}
