import type { TestContext } from "node:test";
import { setCallbackErrorHandler } from "../src/callback-errors.ts";

/** Gets the messages of the errors that callbacks throw while the test runs. */
export function collectCallbackErrors(t: TestContext): string[] {
	const messages: string[] = [];
	setCallbackErrorHandler((error) => void messages.push(error instanceof Error ? error.message : String(error)));
	t.after(() => setCallbackErrorHandler(undefined));
	return messages;
}
