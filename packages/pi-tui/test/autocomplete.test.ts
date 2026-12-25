import assert from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { afterEach, beforeEach, describe, it, test } from "node:test";
import { CombinedAutocompleteProvider } from "../src/autocomplete.ts";

const resolveFdPath = (): string | null => {
	const command = process.platform === "win32" ? "where" : "which";
	const result = spawnSync(command, ["fd"], { encoding: "utf-8" });
	if (result.status !== 0 || !result.stdout) {
		return null;
	}

	const firstLine = result.stdout.split(/\r?\n/).find(Boolean);
	return firstLine ? firstLine.trim() : null;
};

type FolderStructure = {
	dirs?: string[];
	files?: Record<string, string>;
};

const setupFolder = (baseDir: string, structure: FolderStructure = {}): void => {
	const dirs = structure.dirs ?? [];
	const files = structure.files ?? {};

	dirs.forEach((dir) => {
		mkdirSync(join(baseDir, dir), { recursive: true });
	});
	Object.entries(files).forEach(([filePath, contents]) => {
		const fullPath = join(baseDir, filePath);
		mkdirSync(dirname(fullPath), { recursive: true });
		writeFileSync(fullPath, contents);
	});
};

const fdPath = resolveFdPath();
const isFdInstalled = Boolean(fdPath);

const requireFdPath = (): string => {
	if (!fdPath) {
		throw new Error("fd is not available");
	}
	return fdPath;
};

const getSuggestions = (
	provider: CombinedAutocompleteProvider,
	lines: string[],
	cursorLine: number,
	cursorCol: number,
	force: boolean = false,
) => provider.getSuggestions(lines, cursorLine, cursorCol, { signal: new AbortController().signal, force });

describe("CombinedAutocompleteProvider", () => {
	it("lists the home directory for ~\\ on Windows", { skip: sep !== "\\" }, async () => {
		const provider = new CombinedAutocompleteProvider([], tmpdir());
		const values = async (line: string) =>
			(await getSuggestions(provider, [line], 0, line.length, true))?.items.map((item) => item.value);

		const listed = await values("~\\");
		assert.ok(listed && listed.length > 0);
		assert.deepStrictEqual(listed, await values("~/"));
	});

	describe("extractPathPrefix", () => {
		it("extracts / from 'hey /' when forced", async () => {
			const provider = new CombinedAutocompleteProvider([], "/tmp");
			const lines = ["hey /"];
			const cursorLine = 0;
			const cursorCol = 5; // After the "/"

			const result = await getSuggestions(provider, lines, cursorLine, cursorCol, true);

			assert.notEqual(result, null, "Should return suggestions for root directory");
			if (result) {
				assert.strictEqual(result.prefix, "/", "Prefix should be '/'");
			}
		});

		it("extracts /A from '/A' when forced", async () => {
			const provider = new CombinedAutocompleteProvider([], "/tmp");
			const lines = ["/A"];
			const cursorLine = 0;
			const cursorCol = 2; // After the "A"

			const result = await getSuggestions(provider, lines, cursorLine, cursorCol, true);

			console.log("Result:", result);
			// This might return null if /A doesn't match anything, which is fine
			// We're mainly testing that the prefix extraction works
			if (result) {
				assert.strictEqual(result.prefix, "/A", "Prefix should be '/A'");
			}
		});

		it("does not trigger for slash commands", async () => {
			const provider = new CombinedAutocompleteProvider([], "/tmp");
			const lines = ["/model"];
			const cursorLine = 0;
			const cursorCol = 6; // After "model"

			const result = await getSuggestions(provider, lines, cursorLine, cursorCol, true);

			console.log("Result:", result);
			assert.strictEqual(result, null, "Should not trigger for slash commands");
		});

		it("triggers for absolute paths after slash command argument", async () => {
			const provider = new CombinedAutocompleteProvider([], "/tmp");
			const lines = ["/command /"];
			const cursorLine = 0;
			const cursorCol = 10; // After the second "/"

			const result = await getSuggestions(provider, lines, cursorLine, cursorCol, true);

			console.log("Result:", result);
			assert.notEqual(result, null, "Should trigger for absolute paths in command arguments");
			if (result) {
				assert.strictEqual(result.prefix, "/", "Prefix should be '/'");
			}
		});
	});

	describe("fd @ file suggestions", { skip: !isFdInstalled }, () => {
		let rootDir = "";
		let baseDir = "";
		let outsideDir = "";

		beforeEach(() => {
			rootDir = mkdtempSync(join(tmpdir(), "pi-autocomplete-root-"));
			baseDir = join(rootDir, "cwd");
			outsideDir = join(rootDir, "outside");
			mkdirSync(baseDir, { recursive: true });
			mkdirSync(outsideDir, { recursive: true });
		});

		afterEach(() => {
			rmSync(rootDir, { recursive: true, force: true });
		});

		test("includes gitignored files by match quality only when explicitly enabled", async () => {
			assert.strictEqual(spawnSync("git", ["init", "--quiet"], { cwd: baseDir }).status, 0);
			setupFolder(baseDir, {
				dirs: ["src"],
				files: {
					".gitignore": "ignored.ts\n",
					"README.md": "readme",
					"ignored.ts": "ignored",
				},
			});

			const line = "@";
			const defaultProvider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const defaultResult = await getSuggestions(defaultProvider, [line], 0, line.length);
			const defaultValues = defaultResult?.items.map((item) => item.value) ?? [];
			assert.ok(defaultValues.includes("@README.md"));
			assert.ok(defaultValues.includes("@src/"));
			assert.ok(!defaultValues.includes("@ignored.ts"));

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath(), [], {
				includeGitignoredFiles: true,
			});
			const result = await getSuggestions(provider, [line], 0, line.length);
			const values = result?.items.map((item) => item.value) ?? [];
			assert.strictEqual(values.at(-1), "@ignored.ts");
			assert.ok(values.indexOf("@README.md") < values.indexOf("@ignored.ts"));
			assert.ok(values.indexOf("@src/") < values.indexOf("@ignored.ts"));

			const weakFiles: Record<string, string> = { ".gitignore": ".tmp/**\n", ".tmp/ignored.ts": "ignored" };
			for (let i = 0; i < 25; i++) weakFiles[`weak-${i}.tmp.ts`] = "export {};";
			setupFolder(baseDir, { files: weakFiles });
			const exact = await getSuggestions(provider, ["@.tmp"], 0, 5);
			assert.strictEqual(exact?.items[0]?.value, "@.tmp/");
		});

		test("recognizes @ after CJK punctuation without consuming the preceding text", async () => {
			setupFolder(baseDir, { files: { "README.md": "readme" } });
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const before of ["查看，", "\u3000", ..."，．：；！？（）［］｛｝“”‘’…—。、「」『』《》【】"]) {
				for (const force of [false, true]) {
					const line = `${before}@REA`;
					const result = await getSuggestions(provider, [line], 0, line.length, force);
					assert.ok(result, line);
					assert.strictEqual(result.prefix, "@REA");
					assert.deepStrictEqual(
						result.items.map((item) => item.value),
						["@README.md"],
					);
					const applied = provider.applyCompletion([line], 0, line.length, result.items[0]!, result.prefix);
					assert.strictEqual(applied.lines[0], `${before}@README.md `);
					assert.strictEqual(applied.cursorCol, applied.lines[0]!.length);
				}
			}
		});

		test("recognizes @ after opening wrappers like ( and backticks", async () => {
			setupFolder(baseDir, { files: { "README.md": "readme" } });
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const before of ["(", "see (", "[", "`", "<", "{"]) {
				const line = `${before}@REA`;
				const result = await getSuggestions(provider, [line], 0, line.length);
				assert.ok(result, line);
				assert.strictEqual(result.prefix, "@REA");
				const applied = provider.applyCompletion([line], 0, line.length, result.items[0]!, result.prefix);
				assert.strictEqual(applied.lines[0], `${before}@README.md `);
			}
			const embedded = "foo(@REA";
			assert.strictEqual(await getSuggestions(provider, [embedded], 0, embedded.length), null);
		});

		test("preserves CJK characters and embedded @ in attachment paths", async () => {
			setupFolder(baseDir, {
				files: { "文档/说明.md": "text", "文档@备份/说明.md": "backup" },
			});
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const before of ["", "查看，"]) {
				for (const directory of ["文档", "文档@备份"]) {
					const prefix = `@${directory}/说`;
					const line = before + prefix;
					const result = await getSuggestions(provider, [line], 0, line.length);
					assert.ok(result, line);
					assert.strictEqual(result.prefix, prefix);
					assert.deepStrictEqual(
						result.items.map((item) => item.value),
						[`@${directory}/说明.md`],
					);
				}
			}
		});

		test("scopes @ completion to absolute directories written with native separators or forward slashes", async () => {
			setupFolder(outsideDir, { files: { "notes/plan.md": "plan" } });
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const slashOutsideDir = outsideDir.replace(/\\/g, "/");
			for (const prefix of [`@"${outsideDir}${sep}notes${sep}pl`, `@"${slashOutsideDir}/notes/pl`]) {
				const result = await getSuggestions(provider, [prefix], 0, prefix.length);
				assert.ok(result, prefix);
				assert.deepStrictEqual(
					result.items.map((item) => item.value),
					[`@"${slashOutsideDir}/notes/plan.md"`],
					prefix,
				);
			}
		});

		test("completes quoted CJK attachments after prose without losing path segments or quotes", async () => {
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const separator of [" ", "\u3000", "，", "。"]) {
				const directory = `我的${separator}文档`;
				setupFolder(baseDir, {
					files: { [`${directory}/说明.md`]: "text", "文档/说明.md": "not the quoted path" },
				});
				const line = `查看：@"${directory}/说"后文`;
				const cursorCol = line.indexOf('"后文');
				const result = await getSuggestions(provider, [line], 0, cursorCol);
				assert.ok(result);
				assert.strictEqual(result.prefix, `@"${directory}/说`);
				assert.deepStrictEqual(
					result.items.map((item) => item.value),
					[`@"${directory}/说明.md"`],
				);
				const applied = provider.applyCompletion([line], 0, cursorCol, result.items[0]!, result.prefix);
				assert.strictEqual(applied.lines[0], `查看：@"${directory}/说明.md" 后文`);
				assert.strictEqual(applied.cursorCol, `查看：@"${directory}/说明.md" `.length);
			}
		});

		test("does not interpret email addresses or @ after ASCII or CJK letters as attachment prefixes", async () => {
			setupFolder(baseDir, { files: { "README.md": "readme", "example.com": "text" } });
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const before of ["user", "查看", "あ", "カ", "한", "ㄅ", "𠮷", "か\u3099", "禰\u{e0100}", "々", "Ａ"]) {
				for (const name of ["REA", "example.com"]) {
					const line = `${before}@${name}`;
					assert.strictEqual(await getSuggestions(provider, [line], 0, line.length), null, line);
				}
			}
		});

		test("matches file with extension in query", async () => {
			setupFolder(baseDir, {
				files: {
					"file.txt": "content",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@file.txt";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("@file.txt"));
		});

		// #10972
		test("matches regex metacharacters in queries literally", async () => {
			setupFolder(baseDir, {
				files: {
					"pages/[id].tsx": "x",
					"pages/index.tsx": "x",
					"pages/(group).ts": "x",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const [line, expected] of [
				["@pages/[", "@pages/[id].tsx"],
				["@pages/(", "@pages/(group).ts"],
				["@[id", "@pages/[id].tsx"],
			] as const) {
				const result = await getSuggestions(provider, [line], 0, line.length);
				assert.deepStrictEqual(
					result?.items.map((item) => item.value),
					[expected],
					line,
				);
			}
		});

		test("filters are case insensitive", async () => {
			setupFolder(baseDir, {
				dirs: ["src"],
				files: {
					"README.md": "readme",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@re";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value).sort();
			assert.deepStrictEqual(values, ["@README.md"]);
		});

		test("opt-in ignoreCase matches mixed-case queries and prefers exact-case matches within the same tier", async () => {
			setupFolder(baseDir, {
				files: {
					"addUser.ts": "export {};",
					"AddUserService.java": "class AddUserService {}",
					"UserController.java": "class UserController {}",
					"UserAccount.ts": "export {};",
					"userAccountHelper.ts": "export {};",
				},
			});

			const defaultProvider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const defaultAdd = await getSuggestions(defaultProvider, ["@Add"], 0, 4);
			const defaultValues = defaultAdd?.items.map((item) => item.value) ?? [];
			assert.ok(!defaultValues.includes("@addUser.ts"));

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath(), [], {
				ignoreCase: true,
			});
			const addResult = await getSuggestions(provider, ["@Add"], 0, 4);
			const addValues = addResult?.items.map((item) => item.value) ?? [];
			assert.ok(addValues.includes("@addUser.ts"));
			assert.ok(addValues.includes("@AddUserService.java"));
			assert.ok(addValues.indexOf("@AddUserService.java") < addValues.indexOf("@addUser.ts"));

			const upperResult = await getSuggestions(provider, ["@User"], 0, 5);
			const upperValues = upperResult?.items.map((item) => item.value) ?? [];
			assert.ok(upperValues.includes("@UserAccount.ts"));
			assert.ok(upperValues.includes("@userAccountHelper.ts"));
			assert.ok(upperValues.indexOf("@UserAccount.ts") < upperValues.indexOf("@userAccountHelper.ts"));

			const lowerResult = await getSuggestions(provider, ["@user"], 0, 5);
			const lowerValues = lowerResult?.items.map((item) => item.value) ?? [];
			assert.ok(lowerValues.indexOf("@userAccountHelper.ts") < lowerValues.indexOf("@UserAccount.ts"));
		});

		test("ranks directories before files", async () => {
			setupFolder(baseDir, {
				dirs: ["src"],
				files: {
					"src.txt": "text",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@src";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const firstValue = result?.items[0]?.value;
			const hasSrcFile = result?.items?.some((item) => item.value === "@src.txt");
			assert.strictEqual(firstValue, "@src/");
			assert.ok(hasSrcFile);
		});

		test("returns nested file paths", async () => {
			setupFolder(baseDir, {
				files: {
					"src/index.ts": "export {};\n",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@index";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("@src/index.ts"));
		});

		test("matches deeply nested paths", async () => {
			setupFolder(baseDir, {
				files: {
					"packages/tui/src/autocomplete.ts": "export {};",
					"packages/ai/src/autocomplete.ts": "export {};",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@tui/src/auto";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("@packages/tui/src/autocomplete.ts"));
			assert.ok(!values?.includes("@packages/ai/src/autocomplete.ts"));
		});

		test("ranks exact matches before ignored status across additional roots", async () => {
			assert.strictEqual(spawnSync("git", ["init", "--quiet"], { cwd: baseDir }).status, 0);
			assert.strictEqual(spawnSync("git", ["init", "--quiet"], { cwd: outsideDir }).status, 0);
			setupFolder(baseDir, {
				files: { ".gitignore": "shared\n", "shared-cwd.ts": "export {};", shared: "ignored" },
			});
			setupFolder(outsideDir, {
				files: { ".gitignore": "shared\n", "shared-extra.ts": "export {};", shared: "ignored" },
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath(), [outsideDir], {
				includeGitignoredFiles: true,
			});
			const result = await getSuggestions(provider, ["@shared"], 0, 7);

			const values = result?.items.map((item) => item.value) ?? [];
			const cwd = "@shared-cwd.ts";
			const extra = `@${join(outsideDir, "shared-extra.ts").replace(/\\/g, "/")}`;
			const ignoredCwd = values.indexOf("@shared");
			const ignoredExtra = values.indexOf(`@${join(outsideDir, "shared").replace(/\\/g, "/")}`);
			assert.ok(values.includes(cwd));
			assert.ok(values.includes(extra));
			assert.ok(ignoredCwd < values.indexOf(cwd));
			assert.ok(ignoredCwd < values.indexOf(extra));
			assert.ok(ignoredExtra < values.indexOf(cwd));
			assert.ok(ignoredExtra < values.indexOf(extra));
		});

		test("scopes @dir/ queries across every root", async () => {
			setupFolder(baseDir, {
				files: { "sub/cwd-file.ts": "export {};" },
			});
			setupFolder(outsideDir, {
				files: { "sub/extra-file.ts": "export {};" },
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath(), [outsideDir]);
			const result = await getSuggestions(provider, ["@sub/file"], 0, 9);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.ok(values.includes("@sub/cwd-file.ts"));
			assert.ok(values.includes(`@${join(outsideDir, "sub", "extra-file.ts").replace(/\\/g, "/")}`));
		});

		test("deduplicates entries when an additional root is inside cwd", async () => {
			const nestedDir = join(baseDir, "extra");
			setupFolder(nestedDir, {
				files: { "Overlap.ts": "export {};" },
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath(), [nestedDir]);
			const result = await getSuggestions(provider, ["@overlap"], 0, 8);

			const values = result?.items.map((item) => item.value) ?? [];
			const absValue = `@${join(nestedDir, "Overlap.ts").replace(/\\/g, "/")}`;
			const relValue = "@extra/Overlap.ts";
			const overlapCount = values.filter((v) => v === absValue || v === relValue).length;
			assert.strictEqual(overlapCount, 1);
		});

		test("does not let ignored matches displace a full ordinary result cap across roots", async () => {
			const cwdFiles: Record<string, string> = { ".gitignore": "f-ignored.ts\n", "f-ignored.ts": "ignored" };
			for (let i = 0; i < 15; i++) cwdFiles[`f${i}.ts`] = "export {};";
			setupFolder(baseDir, { files: cwdFiles });
			const extraFiles: Record<string, string> = { ".gitignore": "g-ignored.ts\n", "g-ignored.ts": "ignored" };
			for (let i = 0; i < 15; i++) extraFiles[`g${i}.ts`] = "export {};";
			setupFolder(outsideDir, { files: extraFiles });

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath(), [outsideDir], {
				includeGitignoredFiles: true,
			});
			const result = await getSuggestions(provider, ["@"], 0, 1);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.strictEqual(values.length, 20);
			assert.ok(!values.includes("@f-ignored.ts"));
			assert.ok(!values.includes(`@${join(outsideDir, "g-ignored.ts").replace(/\\/g, "/")}`));
		});

		test("falls back to full-path per root when another root has the scoped directory", async () => {
			setupFolder(baseDir, {
				files: { "packages/tui/src/autocomplete.ts": "export {};" },
			});
			// outsideDir has a top-level src/ but no matching file; a global fallback
			// would skip cwd's full-path search entirely and hide the cwd match.
			setupFolder(outsideDir, {
				files: { "src/other.ts": "export {};" },
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath(), [outsideDir]);
			const result = await getSuggestions(provider, ["@src/auto"], 0, 9);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.ok(values.includes("@packages/tui/src/autocomplete.ts"));
		});

		test("matches directory in middle of path with --full-path", async () => {
			setupFolder(baseDir, {
				files: {
					"src/components/Button.tsx": "export {};",
					"src/utils/helpers.ts": "export {};",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@components/";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("@src/components/Button.tsx"));
			assert.ok(!values?.includes("@src/utils/helpers.ts"));
		});

		test("scopes fuzzy search to relative directories and searches recursively", async () => {
			setupFolder(outsideDir, {
				files: {
					"nested/alpha.ts": "export {};",
					"nested/deeper/also-alpha.ts": "export {};",
					"nested/deeper/zzz.ts": "export {};",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@../outside/a";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("@../outside/nested/alpha.ts"));
			assert.ok(values?.includes("@../outside/nested/deeper/also-alpha.ts"));
			assert.ok(!values?.includes("@../outside/nested/deeper/zzz.ts"));
		});

		test("ranks shallower same-score @ matches before deeper matches", async () => {
			setupFolder(baseDir, {
				dirs: ["scope/aaa/venv/lib/python3.12/site-packages/pkg/core/profile", "scope/projects"],
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@scope/pro";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.strictEqual(values[0], "@scope/projects/");
			assert.ok(values.includes("@scope/aaa/venv/lib/python3.12/site-packages/pkg/core/profile/"));
		});

		test("includes scoped direct children when recursive @ matches are flooded", async () => {
			const floodedDirs = Array.from(
				{ length: 250 },
				(_, index) =>
					`scope/a${String(index + 1).padStart(3, "0")}/venv/lib/python3.12/site-packages/pkg/core/profile`,
			);
			setupFolder(baseDir, {
				dirs: ["scope/projects", ...floodedDirs],
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@scope/pro";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.strictEqual(values[0], "@scope/projects/");
			assert.ok(
				values.some((value) => value.includes("/profile/")),
				"Should keep deep fuzzy matches after direct children",
			);
		});

		test("quotes paths containing whitespace or CJK punctuation for @ suggestions", async () => {
			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			for (const separator of [" ", "\u3000", "，", "。"]) {
				const directory = `my${separator}folder`;
				setupFolder(baseDir, { files: { [`${directory}/test.txt`]: "content" } });
				const line = "@my";
				const result = await getSuggestions(provider, [line], 0, line.length);
				assert.ok(result);
				const item = result.items.find((entry) => entry.value === `@"${directory}/"`);
				assert.ok(item, directory);
				const applied = provider.applyCompletion([line], 0, line.length, item, result.prefix);
				const continued = await getSuggestions(provider, applied.lines, 0, applied.cursorCol);
				assert.strictEqual(continued?.prefix, `@"${directory}/`);
				assert.ok(continued?.items.some((entry) => entry.value === `@"${directory}/test.txt"`));
			}
		});

		test("includes hidden paths but excludes .git", async () => {
			setupFolder(baseDir, {
				dirs: [".pi", ".github", ".git"],
				files: {
					".pi/config.json": "{}",
					".github/workflows/ci.yml": "name: ci",
					".git/config": "[core]",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.ok(values.includes("@.pi/"));
			assert.ok(values.includes("@.github/"));
			assert.ok(!values.some((value) => value === "@.git" || value.startsWith("@.git/")));
		});

		test("follows symlinked directories for fuzzy @ search", async () => {
			setupFolder(baseDir, {
				files: {
					"dir/some_file.txt": "real",
				},
			});
			setupFolder(outsideDir, {
				files: {
					"some_file.txt": "symlinked",
				},
			});
			symlinkSync("../outside", join(baseDir, "symlinked_dir"));

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@some";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.ok(values.includes("@dir/some_file.txt"));
			assert.ok(values.includes("@symlinked_dir/some_file.txt"));
		});

		test("returns symlinked directories when matching their name", async () => {
			setupFolder(outsideDir, {
				files: {
					"nested/file.txt": "symlinked",
				},
			});
			symlinkSync("../outside", join(baseDir, "symlinked_dir"));

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@symlinked";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.ok(values.includes("@symlinked_dir/"));
		});

		test("returns symlinked files without requiring type l", async () => {
			setupFolder(baseDir, {
				files: {
					"original.txt": "content",
				},
			});
			const linkPath = join(baseDir, "link.txt");
			symlinkSync("original.txt", linkPath);

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = "@link";
			const result = await getSuggestions(provider, [line], 0, line.length);

			const values = result?.items.map((item) => item.value) ?? [];
			assert.ok(values.includes("@link.txt"));
		});

		test("returns the same @ suggestions when the cwd path contains the query", async () => {
			const normalBaseDir = join(rootDir, "cwd-normal");
			const queryInPathBaseDir = join(rootDir, "cwd-plan-repro");
			mkdirSync(normalBaseDir, { recursive: true });
			mkdirSync(queryInPathBaseDir, { recursive: true });

			const structure = {
				dirs: ["packages/coding-agent/examples/extensions/plan-mode"],
				files: {
					"packages/coding-agent/examples/extensions/plan-mode/README.md": "readme",
					"packages/tui/docs/plan.md": "plan",
				},
			};
			setupFolder(normalBaseDir, structure);
			setupFolder(queryInPathBaseDir, structure);

			const query = "@plan";
			const normalProvider = new CombinedAutocompleteProvider([], normalBaseDir, requireFdPath());
			const queryInPathProvider = new CombinedAutocompleteProvider([], queryInPathBaseDir, requireFdPath());

			const normalResult = await getSuggestions(normalProvider, [query], 0, query.length);
			const queryInPathResult = await getSuggestions(queryInPathProvider, [query], 0, query.length);

			const normalize = (result: Awaited<ReturnType<typeof getSuggestions>>) =>
				(result?.items ?? []).map((item) => `${item.label} :: ${item.description ?? ""}`).sort();

			assert.deepStrictEqual(normalize(queryInPathResult), normalize(normalResult));
			assert.ok(
				normalize(normalResult).includes("plan-mode/ :: packages/coding-agent/examples/extensions/plan-mode"),
			);
			assert.ok(normalize(normalResult).includes("plan.md :: packages/tui/docs/plan.md"));
		});

		test("continues autocomplete inside quoted @ paths", async () => {
			setupFolder(baseDir, {
				files: {
					"my folder/test.txt": "content",
					"my folder/other.txt": "content",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = '@"my folder/"';
			const result = await getSuggestions(provider, [line], 0, line.length - 1);

			assert.notEqual(result, null, "Should return suggestions for quoted folder path");
			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes('@"my folder/test.txt"'));
			assert.ok(values?.includes('@"my folder/other.txt"'));
		});

		test("applies quoted @ completion without duplicating closing quote", async () => {
			setupFolder(baseDir, {
				files: {
					"my folder/test.txt": "content",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir, requireFdPath());
			const line = '@"my folder/te"';
			const cursorCol = line.length - 1;
			const result = await getSuggestions(provider, [line], 0, cursorCol);

			assert.notEqual(result, null, "Should return suggestions for quoted @ path");
			const item = result?.items.find((entry) => entry.value === '@"my folder/test.txt"');
			assert.ok(item, "Should find test.txt suggestion");

			const applied = provider.applyCompletion([line], 0, cursorCol, item!, result!.prefix);
			assert.strictEqual(applied.lines[0], '@"my folder/test.txt" ');
		});
	});

	describe("dot-slash path completion", () => {
		let baseDir = "";

		beforeEach(() => {
			baseDir = mkdtempSync(join(tmpdir(), "pi-autocomplete-"));
		});

		afterEach(() => {
			rmSync(baseDir, { recursive: true, force: true });
		});

		test("completes Chinese path prefixes after whitespace or CJK punctuation on Tab", async () => {
			setupFolder(baseDir, { files: { "说明.md": "file", "文档/说明.md": "nested file" } });
			const provider = new CombinedAutocompleteProvider([], baseDir);
			const completions = [
				{ prefix: "说", value: "说明.md" },
				{ prefix: "文", value: "文档/" },
				{ prefix: "文档/说", value: "文档/说明.md" },
				{ prefix: "./文档/说", value: "./文档/说明.md" },
				{ prefix: join(baseDir, "文档", "说"), value: `${baseDir.replace(/\\/g, "/")}/文档/说明.md` },
			];
			for (const separator of " \t\u3000\u00a0，：；。！？（「《") {
				for (const { prefix, value } of completions) {
					const before = `查看𠮷${separator}`;
					const line = `${before}${prefix} 后文`;
					const cursorCol = before.length + prefix.length;
					const result = await getSuggestions(provider, [line], 0, cursorCol, true);
					assert.ok(result, line);
					assert.strictEqual(result.prefix, prefix);
					assert.deepStrictEqual(
						result.items.map((item) => item.value),
						[value],
					);
					const applied = provider.applyCompletion([line], 0, cursorCol, result.items[0]!, result.prefix);
					assert.strictEqual(applied.lines[0], `${before}${value} 后文`);
					assert.strictEqual(applied.cursorCol, before.length + value.length);
				}
			}
		});

		test("treats unquoted separators as boundaries even when a matching literal path exists", async () => {
			setupFolder(baseDir, { files: { "归档/说明.md": "other" } });
			const provider = new CombinedAutocompleteProvider([], baseDir);
			for (const separator of [" ", "\u3000", "，", "。"]) {
				const directory = `资料${separator}归档`;
				setupFolder(baseDir, { files: { [`${directory}/说明.md`]: "archive" } });
				for (const marker of ["", "@"]) {
					const line = `${marker}${directory}/说`;
					const result = await getSuggestions(provider, [line], 0, line.length, true);
					assert.ok(result, line);
					assert.strictEqual(result.prefix, "归档/说");
					assert.deepStrictEqual(
						result.items.map((item) => item.value),
						["归档/说明.md"],
					);
				}
				const quoted = `查看，"${directory}/说"后文`;
				const cursorCol = quoted.indexOf('"后文');
				const result = await getSuggestions(provider, [quoted], 0, cursorCol, true);
				assert.ok(result);
				assert.strictEqual(result.prefix, `"${directory}/说`);
				assert.deepStrictEqual(
					result.items.map((item) => item.value),
					[`"${directory}/说明.md"`],
				);
				const applied = provider.applyCompletion([quoted], 0, cursorCol, result.items[0]!, result.prefix);
				assert.strictEqual(applied.lines[0], `查看，"${directory}/说明.md"后文`);
				const missing = `查看，"不存在${separator}归档/说`;
				assert.strictEqual(await getSuggestions(provider, [missing], 0, missing.length, true), null);
			}
		});

		test("handles an empty prefix after whitespace or CJK punctuation consistently", async () => {
			setupFolder(baseDir, { files: { "说明.md": "text" } });
			const provider = new CombinedAutocompleteProvider([], baseDir);
			for (const separator of [" ", "\t", "\u3000", "，", "。"]) {
				for (const force of [false, true]) {
					const line = `查看${separator}`;
					const result = await getSuggestions(provider, [line], 0, line.length, force);
					assert.ok(result, line);
					assert.strictEqual(result.prefix, "");
					assert.deepStrictEqual(
						result.items.map((item) => item.value),
						["说明.md"],
					);
				}
			}
			assert.strictEqual(await getSuggestions(provider, [""], 0, 0), null);
		});

		test("preserves unmatched leading wrappers in literal filenames", async () => {
			setupFolder(baseDir, { files: { "(draft.md": "x" } });
			const provider = new CombinedAutocompleteProvider([], baseDir);
			const line = "see (dra";
			const result = await getSuggestions(provider, [line], 0, line.length, true);
			assert.ok(result);
			assert.strictEqual(result.prefix, "(dra");
			assert.deepStrictEqual(result.items.map((item) => item.value), ["(draft.md"]);
			const applied = provider.applyCompletion([line], 0, line.length, result.items[0]!, result.prefix);
			assert.strictEqual(applied.lines[0], "see (draft.md");
		});

		test("completes paths after opening wrappers like ( [ { < and backticks", async () => {
			setupFolder(baseDir, { files: { "src/main.ts": "x" } });
			const provider = new CombinedAutocompleteProvider([], baseDir);
			for (const wrapper of ["(", "[", "{", "<", "`", "((", "(`"]) {
				for (const prefix of ["src/ma", "./src/ma"]) {
					const before = `see ${wrapper}`;
					const line = `${before}${prefix}`;
					const result = await getSuggestions(provider, [line], 0, line.length, true);
					assert.ok(result, line);
					assert.strictEqual(result.prefix, prefix);
					const value = prefix.replace("src/ma", "src/main.ts");
					assert.deepStrictEqual(
						result.items.map((item) => item.value),
						[value],
					);
					const applied = provider.applyCompletion([line], 0, line.length, result.items[0]!, result.prefix);
					assert.strictEqual(applied.lines[0], `${before}${value}`);
				}
			}
		});

		test("completes quoted paths after opening wrappers", async () => {
			setupFolder(baseDir, { files: { "my dir/main.ts": "x" } });
			const provider = new CombinedAutocompleteProvider([], baseDir);
			const line = 'see ("my dir/ma';
			const result = await getSuggestions(provider, [line], 0, line.length, true);
			assert.ok(result);
			assert.strictEqual(result.prefix, '"my dir/ma');
			assert.deepStrictEqual(
				result.items.map((item) => item.value),
				['"my dir/main.ts"'],
			);
		});

		test("keeps wrappers that are closed inside the path", async () => {
			setupFolder(baseDir, { files: { "[slug]/page.tsx": "x", "(group)/layout.tsx": "x" } });
			const provider = new CombinedAutocompleteProvider([], baseDir);
			for (const [prefix, value] of [
				["[slug]/pa", "[slug]/page.tsx"],
				["(group)/la", "(group)/layout.tsx"],
				["./[slug]/pa", "./[slug]/page.tsx"],
			]) {
				const line = `see ${prefix}`;
				const result = await getSuggestions(provider, [line], 0, line.length, true);
				assert.ok(result, line);
				assert.strictEqual(result.prefix, prefix);
				assert.deepStrictEqual(
					result.items.map((item) => item.value),
					[value],
				);
			}
		});

		test("preserves CJK characters in unprefixed Tab completions", async () => {
			setupFolder(baseDir, { files: { "文档/说明.md": "text" } });
			const provider = new CombinedAutocompleteProvider([], baseDir);
			const line = "文档/说";
			const result = await getSuggestions(provider, [line], 0, line.length, true);
			assert.ok(result);
			assert.strictEqual(result.prefix, line);
			assert.deepStrictEqual(
				result.items.map((item) => item.value),
				["文档/说明.md"],
			);
		});

		test("preserves ./ prefix when completing paths", async () => {
			setupFolder(baseDir, {
				files: {
					"update.sh": "#!/bin/bash",
					"utils.ts": "export {};",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir);
			const line = "./up";
			const result = await getSuggestions(provider, [line], 0, line.length, true);

			assert.notEqual(result, null, "Should return suggestions for ./ path");
			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("./update.sh"), `Expected ./update.sh in ${JSON.stringify(values)}`);
		});

		test("preserves ./ prefix for directory completions", async () => {
			setupFolder(baseDir, {
				dirs: ["src"],
				files: {
					"src/index.ts": "export {};",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir);
			const line = "./sr";
			const result = await getSuggestions(provider, [line], 0, line.length, true);

			assert.notEqual(result, null, "Should return suggestions for ./ directory path");
			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes("./src/"), `Expected ./src/ in ${JSON.stringify(values)}`);
		});
	});

	describe("native absolute path completion", () => {
		let baseDir = "";

		beforeEach(() => {
			baseDir = mkdtempSync(join(tmpdir(), "pi-autocomplete-absolute-"));
			setupFolder(baseDir, { files: { "src/main.ts": "export {};" } });
		});

		afterEach(() => {
			rmSync(baseDir, { recursive: true, force: true });
		});

		test("lists absolute directories written with native separators or forward slashes", async () => {
			const provider = new CombinedAutocompleteProvider([], join(baseDir, "src"));
			const slashBaseDir = baseDir.replace(/\\/g, "/");
			const completions = [
				{ prefix: `${baseDir}${sep}`, value: `"${slashBaseDir}/src/"` },
				{ prefix: `${slashBaseDir}/`, value: `"${slashBaseDir}/src/"` },
				{ prefix: `${baseDir}${sep}sr`, value: `"${slashBaseDir}/src/"` },
				{ prefix: `${baseDir}${sep}src${sep}ma`, value: `"${slashBaseDir}/src/main.ts"` },
			];
			for (const { prefix, value } of completions) {
				const line = `ls "${prefix}`;
				const result = await getSuggestions(provider, [line], 0, line.length, true);
				assert.ok(result, line);
				assert.deepStrictEqual(
					result.items.map((item) => item.value),
					[value],
					line,
				);
			}
		});
	});

	describe("quoted path completion", () => {
		let baseDir = "";

		beforeEach(() => {
			baseDir = mkdtempSync(join(tmpdir(), "pi-autocomplete-"));
		});

		afterEach(() => {
			rmSync(baseDir, { recursive: true, force: true });
		});

		test("quotes paths containing whitespace or CJK punctuation for direct completion", async () => {
			const provider = new CombinedAutocompleteProvider([], baseDir);
			for (const separator of [" ", "\u3000", "，", "。"]) {
				const directory = `my${separator}folder`;
				setupFolder(baseDir, { files: { [`${directory}/test.txt`]: "content" } });
				const line = "my";
				const result = await getSuggestions(provider, [line], 0, line.length, true);
				assert.ok(result);
				const item = result.items.find((entry) => entry.value === `"${directory}/"`);
				assert.ok(item, directory);
				const applied = provider.applyCompletion([line], 0, line.length, item, result.prefix);
				const continued = await getSuggestions(provider, applied.lines, 0, applied.cursorCol, true);
				assert.strictEqual(continued?.prefix, `"${directory}/`);
				assert.deepStrictEqual(
					continued?.items.map((entry) => entry.value),
					[`"${directory}/test.txt"`],
				);
			}
		});

		test("keeps quoted directories before files", async () => {
			setupFolder(baseDir, { dirs: ["z folder", "z，folder"], files: { "a.txt": "text" } });
			const provider = new CombinedAutocompleteProvider([], baseDir);
			const result = await getSuggestions(provider, [""], 0, 0, true);
			assert.ok(result);
			assert.deepStrictEqual(
				result.items.map((item) => item.label.endsWith("/")),
				[true, true, false],
			);
		});

		test("continues completion inside quoted paths", async () => {
			setupFolder(baseDir, {
				files: {
					"my folder/test.txt": "content",
					"my folder/other.txt": "content",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir);
			const line = '"my folder/"';
			const result = await getSuggestions(provider, [line], 0, line.length - 1, true);

			assert.notEqual(result, null, "Should return suggestions for quoted folder path");
			const values = result?.items.map((item) => item.value);
			assert.ok(values?.includes('"my folder/test.txt"'));
			assert.ok(values?.includes('"my folder/other.txt"'));
		});

		test("applies quoted completion without duplicating closing quote", async () => {
			setupFolder(baseDir, {
				files: {
					"my folder/test.txt": "content",
				},
			});

			const provider = new CombinedAutocompleteProvider([], baseDir);
			const line = '"my folder/te"';
			const cursorCol = line.length - 1;
			const result = await getSuggestions(provider, [line], 0, cursorCol, true);

			assert.notEqual(result, null, "Should return suggestions for quoted path");
			const item = result?.items.find((entry) => entry.value === '"my folder/test.txt"');
			assert.ok(item, "Should find test.txt suggestion");

			const applied = provider.applyCompletion([line], 0, cursorCol, item!, result!.prefix);
			assert.strictEqual(applied.lines[0], '"my folder/test.txt"');
		});
	});
});
