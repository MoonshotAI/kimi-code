/** Values made from strings, kept for as long as one of the last frames asked for them. */
export class FrameCache<T> {
	private readonly create: (key: string) => T;
	private current = new Map<string, T>();
	private last = new Map<string, T>();
	private beforeLast = new Map<string, T>();

	constructor(create: (key: string) => T) {
		this.create = create;
	}

	get(key: string): T {
		let value = this.current.get(key);
		if (value === undefined) {
			value = this.last.get(key) ?? this.beforeLast.get(key) ?? this.create(key);
			this.current.set(key, value);
		}
		return value;
	}

	endFrame(): void {
		this.beforeLast = this.last;
		this.last = this.current;
		this.current = new Map();
	}
}
