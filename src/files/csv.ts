import type { Cell, Sheet, Table } from "./table";

export type Separator = "," | ";" | "\t";

/** Excel goes by the computer's language: where 1.5 is written 1,5 it expects semicolons. */
export const localSeparator = (): Separator => ((1.5).toLocaleString().includes(",") ? ";" : ",");

export function writeCsv({ columns, rows }: Table, separator: Separator = ","): string {
  const line = (cells: Cell[]) => cells.map((c) => quote(c, separator)).join(separator);
  return [columns, ...rows].map(line).join("\r\n") + "\r\n";
}

function quote(cell: Cell, separator: Separator): string {
  if (cell === null || cell instanceof Uint8Array) return "";
  let text = String(cell);
  // Names come from public databases, and a spreadsheet would run one that is written like a formula.
  if (typeof cell === "string" && /^[=+\-@].*[(|!]/s.test(text)) text = `'${text}`;
  return text.includes(separator) || /["\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Finds out by itself what is between the columns. `isHeader` tells whether the first line has names or is data already. */
export function readCsv(text: string, name: string, isHeader: (line: string[]) => boolean): Sheet {
  text = text.replace(/^\ufeff/, "");
  // Excel's own way of telling.
  const told = text.match(/^sep=(.)\r?\n/i);
  if (told) text = text.slice(told[0].length);
  const separator = told?.[1] ?? guess(text);
  const lines = split(text, separator).filter((l) => l.some((c) => c.trim()));
  if (!lines.length) return { name, columns: [], rows: [] };
  const width = Math.max(...lines.map((l) => l.length));
  const first = isHeader(lines[0]) ? (lines.shift() as string[]) : [];
  const columns = Array.from({ length: width }, (_, i) => first[i]?.trim() || `Column ${i + 1}`);
  return { name, columns, rows: lines };
}

/** The one that cuts the first lines into the same number of pieces most often. */
function guess(text: string): string {
  const start = text.slice(0, 20_000);
  let [best, score] = [",", 0];
  for (const s of [",", ";", "\t", "|"]) {
    const lines = split(start, s).slice(0, 20);
    const width = lines[0]?.length ?? 1;
    const alike = width > 1 ? lines.filter((l) => l.length === width).length / lines.length + width / 100 : 0;
    if (alike > score) [best, score] = [s, alike];
  }
  return best;
}

function split(text: string, separator: string): string[][] {
  const lines: string[][] = [];
  let line: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') cell += text[++i];
      else quoted = false;
    } else if (c === '"' && !cell.trim()) [quoted, cell] = [true, ""];
    else if (c === separator) {
      line.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      lines.push([...line, cell]);
      [line, cell] = [[], ""];
    } else cell += c;
  }
  if (cell || line.length) lines.push([...line, cell]);
  return lines;
}
