import { reportCallbackError } from "./callback-errors.ts";

/** By default, every animation frame lands on a multiple of this many milliseconds of the clock. */
export const ANIMATION_FRAME_INTERVAL_MS = 120;
export const MAX_ANIMATION_FRAME_RATE = 60;

/** Time source and timers behind animation frames. Tests pass a manual clock. */
export interface AnimationClock {
	now(): number;
	setTimeout(callback: () => void, delayMs: number): unknown;
	clearTimeout(handle: unknown): void;
}

function systemClock(): AnimationClock {
	// Keeps the timers and time source that exist now. Looking them up on every frame would move a running frame chain
	// onto fake timers a later test installs.
	const now = performance.now.bind(performance);
	const { setTimeout, clearTimeout } = globalThis;
	return {
		now,
		setTimeout: (callback, delayMs) => setTimeout(callback, delayMs).unref(),
		clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
	};
}

/**
 * Runs `requestAnimationFrame` callbacks the way a browser does, on one timer shared by every
 * request. See `TUI.requestAnimationFrame` for the contract.
 */
export class AnimationFrameScheduler {
	private readonly requests = new Map<number, (time: number) => void>();
	private nextHandle = 1;
	private frame: { readonly time: number; readonly timer: unknown } | undefined;
	/** Whether the timer of the frame has fired, and what draws it has not run it yet. */
	private due = false;
	private lastFrameTime = Number.NEGATIVE_INFINITY;
	private intervalMs = ANIMATION_FRAME_INTERVAL_MS;
	private paused = false;
	/** What draws the frames of the screens that run, the last one started last. */
	private readonly screens = new Set<() => void>();
	private readonly givenClock: AnimationClock | undefined;
	private clock: AnimationClock;

	constructor(clock?: AnimationClock) {
		this.givenClock = clock;
		this.clock = clock ?? systemClock();
	}

	requestAnimationFrame(callback: (time: number) => void): number {
		const handle = this.nextHandle++;
		this.requests.set(handle, callback);
		this.schedule();
		return handle;
	}

	cancelAnimationFrame(handle: number): void {
		this.requests.delete(handle);
		if (this.requests.size === 0) this.unschedule();
	}

	/** Stops the timer once no screen runs, and keeps every request until {@link resume}. */
	pause(drawFrame?: () => void): void {
		if (drawFrame) this.screens.delete(drawFrame);
		this.paused = this.screens.size === 0;
		this.reschedule();
	}

	/**
	 * Continues on the next frame; frames missed while paused are not replayed. From then on, `drawFrame` of a screen is
	 * called when a frame is due, and calls {@link runDueFrame} right before it draws.
	 */
	resume(drawFrame?: () => void): void {
		this.unschedule();
		if (this.screens.size === 0) {
			this.clock = this.givenClock ?? systemClock();
			this.lastFrameTime = Number.NEGATIVE_INFINITY;
		}
		if (drawFrame) this.screens.add(drawFrame);
		this.paused = false;
		this.schedule();
	}

	/** Runs the callbacks now if their frame is due, for a renderer about to draw what they change. */
	runDueFrame(): void {
		const { frame } = this;
		if (frame === undefined || (!this.due && this.clock.now() < frame.time)) return;
		this.unschedule();
		// A timer can fire a little before its due time or long after it. The frame keeps a grid
		// time either way, and frames missed while the event loop was busy are skipped.
		const time = Math.max(frame.time, latestFrameTime(this.clock.now(), this.intervalMs));
		this.lastFrameTime = time;
		for (const handle of [...this.requests.keys()]) {
			const callback = this.requests.get(handle);
			if (callback === undefined) continue;
			this.requests.delete(handle);
			try {
				callback(time);
			} catch (error) {
				reportCallbackError(error);
			}
		}
	}

	setFrameRate(fps: number): void {
		if (!Number.isInteger(fps) || fps < 1 || fps > MAX_ANIMATION_FRAME_RATE) {
			throw new RangeError(`An animation frame rate must be a whole number from 1 to ${MAX_ANIMATION_FRAME_RATE}, got ${fps}`);
		}
		this.intervalMs = 1000 / fps;
		this.reschedule();
	}

	private schedule(): void {
		if (this.frame !== undefined || this.paused || this.requests.size === 0) return;
		const now = this.clock.now();
		const time = Math.max(this.lastFrameTime, latestFrameTime(now, this.intervalMs)) + this.intervalMs;
		const timer = this.clock.setTimeout(() => {
			this.due = true;
			const drawFrame = [...this.screens].at(-1);
			if (drawFrame) drawFrame();
			else this.runDueFrame();
		}, time - now);
		this.frame = { time, timer };
	}

	private unschedule(): void {
		if (this.frame !== undefined) this.clock.clearTimeout(this.frame.timer);
		this.frame = undefined;
		this.due = false;
	}

	private reschedule(): void {
		this.unschedule();
		this.schedule();
	}
}

/** Runs the callbacks of every screen and of the global functions. They wait until a screen starts. */
export const animationFrames = new AnimationFrameScheduler();
animationFrames.pause();

declare global {
	/**
	 * Calls `callback` once before the next animation frame, as in a browser: with the time of the frame, and before the
	 * TuiDomScreen that runs lays it out and writes it. It is `requestAnimationFrame()` of the screen that runs. While no
	 * screen runs, the callback waits until one starts.
	 *
	 * Unlike in a browser, the frame is written as soon as its callbacks return, so what a callback changes after an
	 * `await` shows in the next frame, where a browser runs that code before it paints.
	 */
	function requestAnimationFrame(callback: (time: number) => void): number;
	/** Drops a callback that was not called yet; does nothing for any other handle. */
	function cancelAnimationFrame(handle: number): void;
}

/** Defines requestAnimationFrame() and cancelAnimationFrame() for code that uses them as in a browser. */
export function installAnimationFrameGlobals(): void {
	globalThis.requestAnimationFrame = (callback) => animationFrames.requestAnimationFrame(callback);
	globalThis.cancelAnimationFrame = (handle) => animationFrames.cancelAnimationFrame(handle);
}

function latestFrameTime(now: number, intervalMs: number): number {
	return Math.floor(now / intervalMs) * intervalMs;
}
