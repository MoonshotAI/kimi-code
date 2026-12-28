import type { LayoutEffect } from "./tui.ts";

const MAX_LAYOUT_EFFECT_PASSES = 10;

export interface LayoutPasses<T> {
	layout(pass: number): T;
	beforeEffects(frame: T): void;
	beforeNextPass(frame: T, force: boolean, contentChanged: boolean): void;
}

export class LayoutEffects {
	private readonly effects = new Set<LayoutEffect>();
	private running = false;
	private renderRequested = false;
	private contentChanged = false;
	private forceRequested = false;

	get active(): boolean {
		return this.running;
	}

	add(effect: LayoutEffect): () => void {
		this.effects.add(effect);
		return () => {
			this.effects.delete(effect);
		};
	}

	deferRender(force: boolean): boolean {
		if (!this.running) return false;
		if (force) this.forceRequested = true;
		this.contentChanged = true;
		this.renderRequested = true;
		return true;
	}

	deferViewRender(): boolean {
		if (!this.running) return false;
		this.renderRequested = true;
		return true;
	}

	settle<T>(passes: LayoutPasses<T>): T {
		for (let pass = 0; ; pass++) {
			const frame = passes.layout(pass);
			if (this.effects.size === 0) return frame;
			passes.beforeEffects(frame);
			this.renderRequested = false;
			this.contentChanged = false;
			this.forceRequested = false;
			this.running = true;
			try {
				for (const effect of [...this.effects]) {
					if (this.effects.has(effect)) effect();
				}
			} finally {
				this.running = false;
			}
			if (!this.renderRequested) return frame;
			passes.beforeNextPass(frame, this.forceRequested, this.contentChanged);
			if (pass + 1 >= MAX_LAYOUT_EFFECT_PASSES) {
				throw new Error(`Layout effects did not stabilize after ${MAX_LAYOUT_EFFECT_PASSES} passes`);
			}
		}
	}
}
