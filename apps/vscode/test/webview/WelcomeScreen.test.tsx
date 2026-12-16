import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const bridgeMock = vi.hoisted(() => ({
  checkFileExists: vi.fn(async () => true),
  getKimiSessions: vi.fn(async () => []),
}));

vi.mock("@/services", () => ({
  bridge: bridgeMock,
}));

import { WelcomeScreen } from "@/components/WelcomeScreen";

describe("WelcomeScreen Pro Tips", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bridgeMock.checkFileExists.mockResolvedValue(true);
    bridgeMock.getKimiSessions.mockResolvedValue([]);
  });

  it("renders Pro Tips as a semantic bulleted list without literal bullet characters", async () => {
    render(<WelcomeScreen />);

    const list = await waitFor(() => screen.getByRole("list"));
    expect(list.tagName).toBe("UL");
    expect(list.className).toContain("list-disc");
    expect(list.className).toContain("list-outside");
    expect(list.className).toContain("pl-4");

    const items = screen.getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Use YOLO mode to auto-approve tool calls",
      "AGENTS.md helps me understand your codebase",
      "Enable Thinking for complex tasks",
    ]);
    expect(list.textContent).not.toContain("•");
  });
});
