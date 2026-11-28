import { describe, expect, it } from "vitest";
import { LEGAL_DRAFT_TEXTS } from "../../lib/registration/legal-draft-texts";
import { legalInlineParts, parseLegalMarkdown } from "./legal-markdown";

describe("legal draft formatting", () => {
  it("renders emphasis as structured text without Markdown markers", () => {
    expect(legalInlineParts("До **важно** после")).toEqual([
      { text: "До ", bold: false }, { text: "важно", bold: true }, { text: " после", bold: false },
    ]);
    expect(legalInlineParts("<script>" )).toEqual([{ text: "<script>", bold: false }]);
  });
  it("parses all six privacy rows with four cells and preserves their content", () => {
    const blocks = parseLegalMarkdown(LEGAL_DRAFT_TEXTS.privacy);
    const table = blocks.find((block) => block.type === "table");
    if (!table || table.type !== "table") throw new Error("Missing privacy table");
    expect(table.headers).toEqual(["Цель", "Субъекты и данные", "Основание", "Срок / критерий"]);
    expect(table.rows).toHaveLength(6);
    const raw = LEGAL_DRAFT_TEXTS.privacy.split("\n").filter((line) => line.startsWith("|")).slice(2);
    expect(table.rows).toEqual(raw.map((line) => line.slice(1, -1).split("|").map((cell) => cell.trim())));
    expect(blocks.some((block) => block.type === "h2" && block.text.startsWith("4."))).toBe(true);
  });
  it("preserves malformed tables as ordinary text instead of losing content", () => {
    expect(parseLegalMarkdown("| A | B |\n|---|---|\n| one |" )).toEqual([
      { type: "paragraph", text: "| A | B |" }, { type: "paragraph", text: "|---|---|" }, { type: "paragraph", text: "| one |" },
    ]);
  });
});
