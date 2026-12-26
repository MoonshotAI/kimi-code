import assert from "node:assert";
import { describe, it } from "node:test";
import { isRgiEmoji, terminalSpacingMarkRegex } from "../src/utils.ts";

const referenceEmoji = /^\p{RGI_Emoji}$/v;
const referenceSpacingMark =
	/^(?:[\p{Spacing_Mark}--[\u1734\u302E\u302F]]|[\u065F\u0F7F\u102B\u102C\u1031\u1033-\u1035\u1038\u103A-\u103E])+$/v;

function differences(matches: (text: string) => boolean, reference: RegExp): string[] {
	const found: string[] = [];
	for (let code = 0; code <= 0x10ffff; code++) {
		const text = String.fromCodePoint(code);
		if (matches(text) !== reference.test(text)) found.push(code.toString(16));
	}
	return found;
}

describe("character classification shortcuts", () => {
	it("classifies every single code point as an emoji exactly like RGI_Emoji", () => {
		assert.deepStrictEqual(differences(isRgiEmoji, referenceEmoji), []);
	});

	it("classifies every single code point as a spacing mark exactly like the set difference", () => {
		assert.deepStrictEqual(
			differences((text) => terminalSpacingMarkRegex.test(text), referenceSpacingMark),
			[],
		);
	});

	it("agrees on sequences and on text that is not one emoji", () => {
		for (const text of ["", "👨‍👩‍👧", "🇨🇳", "🇨", "👍🏽", "❤️", "❤", "1️⃣", "☺️", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "👍👍", "a👍", "ab"]) {
			assert.strictEqual(isRgiEmoji(text), referenceEmoji.test(text), JSON.stringify(text));
		}
		for (const text of ["", "\u0903\u093e", "\u0903\u302e", "\u302e\u0903", "\u1734\u0903", "\u102b\u0903", "a\u0903"]) {
			assert.strictEqual(terminalSpacingMarkRegex.test(text), referenceSpacingMark.test(text), JSON.stringify(text));
		}
	});
});
