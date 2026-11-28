// Limited Markdown grammar for the checked-in legal drafts, not a general Markdown engine.
export type LegalBlock =
  | { type: "h1" | "h2" | "paragraph"; text: string }
  | { type: "table"; headers: string[]; rows: string[][] };

function cells(line: string): string[] {
  return line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
}

function isRow(line: string): boolean {
  return line.trim().startsWith("|") && line.trim().endsWith("|");
}

export function parseLegalMarkdown(source: string): LegalBlock[] {
  const lines = source.split(/\r?\n/);
  const blocks: LegalBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const next = lines[i + 1] ?? "";
    if (isRow(line) && isRow(next)) {
      const headers = cells(line);
      const separator = cells(next);
      if (headers.length === separator.length && separator.every((cell) => /^:?-{3,}:?$/.test(cell))) {
        const rows: string[][] = [];
        let end = i + 2;
        while (end < lines.length && isRow(lines[end])) {
          const row = cells(lines[end]);
          if (row.length !== headers.length) break;
          rows.push(row);
          end++;
        }
        if (rows.length) {
          blocks.push({ type: "table", headers, rows });
          i = end - 1;
          continue;
        }
      }
    }
    if (line.startsWith("# ")) blocks.push({ type: "h1", text: line.slice(2) });
    else if (line.startsWith("## ")) blocks.push({ type: "h2", text: line.slice(3) });
    else blocks.push({ type: "paragraph", text: line });
  }
  return blocks;
}

export function legalInlineParts(text: string): { text: string; bold: boolean }[] {
  return text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part) => ({
    text: /^\*\*[^*]+\*\*$/.test(part) ? part.slice(2, -2) : part,
    bold: /^\*\*[^*]+\*\*$/.test(part),
  }));
}
