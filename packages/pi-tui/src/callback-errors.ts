let handler: ((error: unknown) => void) | undefined;

/**
 * Sets what gets the errors that callbacks throw: event listeners, connectedCallback() and disconnectedCallback(),
 * animation frame callbacks and those of a ResizeObserver. The other callbacks and the frame go on. Without a handler,
 * each error is an uncaught exception of the process, as one that a listener of Node's EventTarget throws.
 */
export function setCallbackErrorHandler(next: ((error: unknown) => void) | undefined): void {
	handler = next;
}

export function reportCallbackError(error: unknown): void {
	if (handler !== undefined) {
		handler(error);
		return;
	}
	process.nextTick(() => {
		throw error;
	});
}
