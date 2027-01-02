/**
 * notification-card-background.test.ts — the completion notification's card fill.
 *
 * pi's CustomMessageComponent wraps only its default rendering in a
 * `customMessageBg` box; when a registered renderer returns a component, pi
 * inserts it bare, on the assumption that the renderer styled it. The
 * notification renderer returned an unstyled Container of Text/Markdown
 * children, so the card sat on the terminal background instead of the card
 * tint every other custom message has.
 */
import { afterEach, describe, expect, it } from "vitest";
import subagentsExtension from "../src/index.js";
import type { NotificationDetails } from "../src/types.js";
import { type Hermetic, hermeticDir, makePi } from "./helpers/boot-extension.js";

const BG_OPEN = "\u0001";
const BG_CLOSE = "\u0002";

/** A theme whose background marks the text it paints, and records the token used. */
function markingTheme() {
  const painted: string[] = [];
  const theme = {
    fg: (_color: string, text: string) => text,
    bold: (text: string) => text,
    bg: (color: string, text: string) => {
      painted.push(color);
      return `${BG_OPEN}${text}${BG_CLOSE}`;
    },
  };
  return { theme, painted };
}

/** Visible cells of one line without its background markers or ANSI. */
function visible(line: string): string {
  return line
    .replaceAll(BG_OPEN, "")
    .replaceAll(BG_CLOSE, "")
    .replace(/\u001b\[[0-9;]*m/g, "");
}

const details: NotificationDetails = {
  id: "a1",
  description: "the one",
  status: "completed",
  toolUses: 3,
  turnCount: 2,
  maxTurns: 10,
  totalTokens: 1_000,
  totalCost: 0,
  durationMs: 5_000,
  resultPreview: "# Summary\n\nPoint one.",
};

describe("the completion notification card has a background", () => {
  let hermetic: Hermetic | undefined;

  afterEach(() => {
    hermetic?.restore();
    hermetic = undefined;
  });

  function render(options: { expanded?: boolean; outputPad?: number } = {}, width = 60) {
    hermetic = hermeticDir();
    const { pi } = makePi();
    subagentsExtension(pi);
    const [, renderer] = pi.registerMessageRenderer.mock.calls[0];
    const { theme, painted } = markingTheme();
    const lines = renderer(
      { details },
      { expanded: options.expanded ?? false, outputPad: options.outputPad ?? 1 },
      theme,
    ).render(width);
    return { lines, painted, width };
  }

  it("paints every card row, in both collapsed and expanded views", () => {
    for (const expanded of [false, true]) {
      const { lines, painted } = render({ expanded });
      expect(painted.length, "the renderer must apply customMessageBg itself").toBeGreaterThan(0);
      expect(painted.every(color => color === "customMessageBg")).toBe(true);
      for (const [index, line] of lines.entries()) {
        expect(line, `row ${index} should carry the card background`).toContain(BG_OPEN);
        expect(line).toContain(BG_CLOSE);
      }
    }
  });

  it("fills the full row width, including vertical padding rows", () => {
    const { lines, width } = render();
    expect(lines.length).toBeGreaterThan(2);
    for (const [index, line] of lines.entries()) {
      expect(visible(line).length, `row ${index} should be padded to the card width`).toBe(width);
    }
  });

  it("uses outputPad for the card's left gutter", () => {
    const { lines } = render({ outputPad: 2 });
    const row = lines.find(line => visible(line).includes("the one"))!;
    expect(visible(row).startsWith("  ✓ the one")).toBe(true);
  });
});
