import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const FILES = ["src/app.ts", "src/app.test.ts", "vite.config.ts", ".github/workflows/ci.yml", "package.json", "README.md"];

const bridgeMock = vi.hoisted(() => ({
  checkFilesExist: vi.fn(),
  openFile: vi.fn(async () => undefined),
  getImageDataUri: vi.fn(async () => null),
}));

vi.mock("@/services", () => ({ bridge: bridgeMock, Events: {} }));

import { Markdown } from "@/components/Markdown";

beforeEach(() => {
  bridgeMock.openFile.mockClear();
  bridgeMock.checkFilesExist.mockImplementation(async (paths: string[]) =>
    Object.fromEntries(paths.map((path) => [path, FILES.includes(path)])),
  );
});

describe("code locations in a reply", () => {
  it.each([
    ["src/app.ts:42", ["src/app.ts", 42, undefined]],
    ["src/app.ts:7:5", ["src/app.ts", 7, 5]],
    ["src/app.ts:10-12", ["src/app.ts", 10, undefined]],
    ["src/app.test.ts:12", ["src/app.test.ts", 12, undefined]],
    ["./vite.config.ts:3", ["vite.config.ts", 3, undefined]],
    [".github/workflows/ci.yml:3", [".github/workflows/ci.yml", 3, undefined]],
    ["src/app.ts", ["src/app.ts", undefined, undefined]],
  ])("opens %s at the place it names", async (location, target) => {
    render(<Markdown content={`The bug is in \`${location}\`.`} enableEnrichment />);

    fireEvent.click(await screen.findByRole("button", { name: location }));

    expect(bridgeMock.openFile).toHaveBeenCalledExactlyOnceWith(...target);
  });

  it("links each file of a list written with slashes, and nothing that is not a file", async () => {
    render(<Markdown content="Edit package.json/README.md, then open example.com:8080 at 10:30." enableEnrichment />);

    await screen.findByRole("button", { name: "README.md" });

    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["package.json", "README.md"]);
  });
});
