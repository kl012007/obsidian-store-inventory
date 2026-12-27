import { strToU8, zipSync, Zippable } from "fflate";
import { fold } from "./codes";
import { Separator, writeCsv } from "./files/csv";
import { writeSqlite } from "./files/sqlite";
import { Cell, Table, unique, utf8 } from "./files/table";
import { writeXlsx } from "./files/xlsx";
import { barcodeOf, type Level, levelOf, numberIn } from "./item";
import type { Props } from "./sync-core";
import { t } from "./words";

export const OPS = { contains: "contains", is: "is", not: "is not", least: "is at least", most: "is at most", filled: "is filled in", empty: "is empty" } as const;
export type Op = keyof typeof OPS;
export interface Filter {
  prop: string;
  op: Op;
  value: string;
}

interface FormatInfo {
  name: string;
  about: string;
  extension: string;
  /** Has a fixed layout, so the choice of details doesn't matter. */
  fixed?: boolean;
  /** Keeps photos inside, instead of next to it in a zip. */
  holdsPhotos?: boolean;
}
export const FORMATS = {
  xlsx: { name: "Excel", about: "A workbook that also opens in Google Sheets, Numbers and LibreOffice.", extension: "xlsx" },
  csv: { name: "CSV", about: "One plain table that almost every app can read.", extension: "csv" },
  sqlite: { name: "SQLite", about: "A database with one table.", extension: "sqlite", holdsPhotos: true },
  json: { name: "JSON", about: "For scripts and other apps. Lists stay lists.", extension: "json" },
  html: { name: "Web page", about: "A list to look at, share or print. Opens in any browser.", extension: "html", holdsPhotos: true },
  md: { name: "Markdown", about: "A table for a note.", extension: "md" },
  notes: { name: "Notes", about: "A zip with the notes and photos themselves, to unpack in another vault.", extension: "zip", fixed: true, holdsPhotos: true },
} satisfies Record<string, FormatInfo>;
export type Format = keyof typeof FORMATS;
export const formatInfo = (f: Format): FormatInfo => FORMATS[f];

/** "low" are the ones to reorder: those that run low, and those that ran out. */
export const LEVELS = { all: "All items", low: "To reorder", out: "Out of stock" } as const;
export type LevelChoice = keyof typeof LEVELS;
export const atLevel = (level: Level, choice: LevelChoice): boolean => choice === "all" || level === "out" || (choice === "low" && level === "low");

/** Everything about an export that can be saved and run again. */
export interface Plan {
  /** Which items, by how many are left. */
  level: LevelChoice;
  filters: Filter[];
  /** In this order. null means all there are. */
  columns: string[] | null;
  sort: string;
  down: boolean;
  format: Format;
  photos: boolean;
  separator: Separator;
}
export interface SavedPlan {
  name: string;
  plan: Plan;
}

/** Something in the store, ready to be exported. */
export interface Entry {
  path: string;
  name: string;
  props: Props;
  /** The whole note. Only read if it is needed. */
  content?: string;
  text?: string;
  photo?: { path: string; data: Uint8Array };
}

/** Not properties, but they can be exported as if they were. */
export const NOTE = "@note";
export const TEXT = "@text";

export const defaultPlan = (separator: Separator): Plan => ({
  level: "all", filters: [], columns: null, sort: "title", down: false, format: "xlsx", photos: false, separator,
});

/** From storage, so checked. */
export function readPlans(x: unknown): SavedPlan[] {
  if (!Array.isArray(x)) return [];
  const texts = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
  return x.flatMap((s: { name?: unknown; plan?: Partial<Plan> } | null) => {
    const p = s?.plan;
    if (!p || typeof s?.name !== "string" || !s.name) return [];
    const plan: Plan = {
      level: p.level === "low" || p.level === "out" ? p.level : "all",
      filters: (Array.isArray(p.filters) ? p.filters : []).filter((f) => f && typeof f.prop === "string" && f.op in OPS && typeof f.value === "string"),
      columns: Array.isArray(p.columns) ? texts(p.columns) : null,
      sort: typeof p.sort === "string" ? p.sort : "title",
      down: p.down === true,
      format: p.format && Object.keys(FORMATS).includes(p.format) ? p.format : "xlsx",
      photos: p.photos === true,
      separator: p.separator === ";" || p.separator === "\t" ? p.separator : ",",
    };
    return [{ name: s.name, plan }];
  });
}

// What gets exported

export const levelIn = (props: Props): Level => levelOf({ stock: numberIn(props.stock) ?? 0, low: numberIn(props.minStock) });

export function choose(entries: Entry[], plan: Plan): Entry[] {
  const chosen = entries.filter((e) => atLevel(levelIn(e.props), plan.level) && plan.filters.every((f) => passes(e, f)));
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const key = (e: Entry) => cellOf(e, plan.sort);
  return chosen
    .map((e) => ({ e, k: key(e) }))
    .sort((a, b) => {
      const [none, other] = [a.k === null || a.k === "", b.k === null || b.k === ""];
      if (none !== other) return none ? 1 : -1; // what has no value goes last, either way
      const by = typeof a.k === "number" && typeof b.k === "number" ? a.k - b.k : order.compare(String(a.k), String(b.k));
      return (plan.down ? -by : by) || order.compare(a.e.name, b.e.name);
    })
    .map(({ e }) => e);
}

function passes(e: Entry, { prop, op, value }: Filter): boolean {
  const raw = valueOf(e, prop);
  const values = [raw].flat().filter((v) => v !== null && v !== undefined && v !== "").map(plain);
  if (op === "filled") return values.length > 0;
  if (op === "empty") return !values.length;
  if (!value.trim()) return true; // still being typed
  const want = fold(value);
  const same = (v: string) => fold(v) === want || (Number.isFinite(number(value)) && number(v) === number(value));
  switch (op) {
    case "is": return values.some(same);
    case "not": return !values.some(same);
    case "contains": return values.some((v) => fold(v).includes(want));
    case "least":
    case "most":
      return values.some((v) => {
        const by = Number.isFinite(number(v)) && Number.isFinite(number(value)) ? number(v) - number(value) : v.localeCompare(value.trim());
        return op === "least" ? by >= 0 : by <= 0;
      });
  }
}
const number = (s: string): number => (s.trim() ? Number(s.trim().replace(",", ".")) : NaN);

// The details of each

const ORDER = [NOTE, "title", "barcode", "sku", "category", "brand", "supplier", "unit", "location", "stock", "minStock", "sellPrice", "buyPrice", "vat", "photo", "url", "added"];
/** What only this plugin needs, or what is the same on all of them. */
const HIDDEN = ["received", "soldAs", "itemId", "type"];

/** Every property that is used by at least one of them, in a sensible order. */
export function columnsOf(entries: Entry[]): string[] {
  const found = new Set<string>([NOTE]);
  for (const e of entries) for (const [k, v] of Object.entries(e.props)) if (v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length)) found.add(k);
  const known = ORDER.filter((k) => found.has(k));
  return [...known, ...[...found].filter((k) => !ORDER.includes(k) && !HIDDEN.includes(k)).sort(), ...HIDDEN.filter((k) => found.has(k)), TEXT];
}

/** Without a choice, everything except the text of the notes and what only this plugin needs. */
export const usualColumns = (all: string[]): string[] => all.filter((c) => ![TEXT, NOTE, ...HIDDEN].includes(c));

const LABELS: Record<string, string> = {
  title: "Name", sku: "Stock code", stock: "In stock", minStock: "Low stock at", received: "Ever received", vat: "VAT %", type: "Type", soldAs: "Sold as", itemId: "Item ID", url: "Link", [NOTE]: "Note name", [TEXT]: "Text",
};
export function columnLabel(id: string): string {
  if (LABELS[id]) return t(LABELS[id]);
  const words = id.replace(/(\p{Ll})(\p{Lu})/gu, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);
  return words ? t(words[0].toUpperCase() + words.slice(1)) : id;
}
/** The same for databases and scripts, which would rather have the property's own name. */
const plainName = (id: string): string => id.replace(/^@/, "");

function valueOf(e: Entry, column: string): unknown {
  if (column === NOTE) return e.name;
  if (column === TEXT) return e.text ?? "";
  return Object.prototype.hasOwnProperty.call(e.props, column) ? e.props[column] : null;
}

/** Links lose their brackets, and anything that isn't text or a number becomes text. */
function plain(v: unknown): string {
  if (v && typeof v === "object") return JSON.stringify(v);
  return String(v).replace(/^!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]$/, (_, path: string, name?: string) => name ?? path);
}

export function cellOf(e: Entry, column: string): Cell {
  const v = (column === "barcode" ? barcodeOf(e.props) : null) ?? valueOf(e, column);
  if (v === null || v === undefined || v === "") return null;
  if (Array.isArray(v)) return v.filter((x) => x !== null && x !== undefined).map(plain).join(", ") || null;
  // A code is a name, not an amount: Excel would show it as 8.69E+12.
  if (typeof v === "boolean" || (typeof v === "number" && column !== "barcode" && column !== "sku")) return v;
  return plain(v);
}

/** One line for each item. */
export function toTable(entries: Entry[], columns: string[], name: (id: string) => string): Table {
  return { name: t("Items"), columns: unique(columns.map(name)), rows: entries.map((e) => columns.map((c) => cellOf(e, c))) };
}

// The file

/** `entries` were chosen already. Their text and photos need to be there if the plan asks for them. */
export function build(plan: Plan, entries: Entry[], title: string): { extension: string; data: Uint8Array } {
  const { format } = plan;
  const info = formatInfo(format);
  const photos = plan.photos && !info.fixed;
  const columns = plan.columns ?? usualColumns(columnsOf(entries));
  const files: Zippable = {};

  if (format === "notes") {
    for (const e of entries) {
      files[e.path] = strToU8(e.content ?? "");
      if (e.photo) files[e.photo.path] = [e.photo.data, { level: 0 }];
    }
    return { extension: "zip", data: zipSync(files) };
  }
  // In a zip, photos have a folder of their own, and the table says which is whose.
  if (photos && !info.holdsPhotos) {
    const names = new Map<string, string>();
    const taken = new Set<string>();
    entries = entries.map((e) => {
      if (!e.photo) return e;
      let name = names.get(e.photo.path);
      if (!name) {
        const [, stem, end] = e.photo.path.split("/").pop()?.match(/^(.*?)(\.[^.]*)?$/) ?? ["", "Photo", ""];
        for (let n = 1; !name || taken.has(name.toLowerCase()); n++) name = `${t("Photos")}/${stem}${n > 1 ? ` ${n}` : ""}${end ?? ""}`;
        taken.add(name.toLowerCase());
        names.set(e.photo.path, name);
        files[name] = [e.photo.data, { level: 0 }];
      }
      return { ...e, props: { ...e.props, photo: name } };
    });
  }
  const listed = photos && Object.keys(files).length && !columns.includes("photo") ? [...columns, "photo"] : columns;
  const data = write(plan, entries, listed, title);
  if (!Object.keys(files).length) return { extension: info.extension, data };
  return { extension: "zip", data: zipSync({ [`${title}.${info.extension}`]: data, ...files }) };
}

const BOM = "\ufeff"; // tells Excel that it is UTF-8, or ş and ğ come out wrong

function write(plan: Plan, entries: Entry[], columns: string[], title: string): Uint8Array {
  switch (plan.format) {
    case "xlsx": return writeXlsx([toTable(entries, columns, columnLabel)]);
    case "csv": return utf8(BOM + writeCsv(toTable(entries, columns, columnLabel), plan.separator));
    case "json": return utf8(JSON.stringify(entries.map((e) => Object.fromEntries(columns.map((c) => [plainName(c), json(e, c)]).filter(([, v]) => v !== null && v !== undefined))), null, 2));
    case "sqlite": {
      const table = { ...toTable(entries, columns, plainName), name: "items" };
      if (plan.photos) {
        table.columns = unique([...table.columns, "photoImage"]);
        table.rows = table.rows.map((r, n) => [...r, entries[n].photo?.data ?? null]);
      }
      return writeSqlite([table]);
    }
    case "html": return utf8(webPage(entries, columns, title, plan.photos));
    case "md": return utf8(markdown(toTable(entries, columns, columnLabel), title));
    default: throw new Error(`Unknown format ${plan.format}`);
  }
}

function json(e: Entry, column: string): unknown {
  const v = valueOf(e, column);
  return column === "photo" || column === "barcode" || column === "sku" ? cellOf(e, column) : v;
}

const inCell = (c: Cell): string => (c === null || c instanceof Uint8Array ? "" : String(c));

function markdown(table: Table, title: string): string {
  const safe = (c: Cell) => inCell(c).replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
  const line = (cells: Cell[]) => `| ${cells.map(safe).join(" | ")} |`;
  return [`# ${title}`, "", line(table.columns), line(table.columns.map(() => "---")), ...table.rows.map(line), ""].join("\n");
}

const escape = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const PAGE_STYLE = `:root{color-scheme:light dark}body{font:15px/1.5 system-ui,sans-serif;margin:2.5rem auto;max-width:1200px;padding:0 1.25rem}h1{font-weight:600}.wide{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:.92em}th,td{text-align:left;vertical-align:top;padding:.5rem .75rem .5rem 0;border-bottom:1px solid #8883}th{font-weight:500;opacity:.65;white-space:nowrap}td{white-space:pre-line}.day{white-space:nowrap}img{display:block;width:56px;border-radius:3px}small{opacity:.65}@media print{body{margin:0;max-width:none}tr{break-inside:avoid}}`;

function webPage(entries: Entry[], columns: string[], title: string, photos: boolean): string {
  const shown = photos ? columns.filter((c) => c !== "photo") : columns;
  const cell = (c: Cell, column: string) => {
    const text = escape(inCell(c));
    return /^https?:\/\//.test(text) && column !== TEXT ? `<a href="${text}">${text.replace(/^https?:\/\/(www\.)?([^/]*).*$/, "$2")}</a>` : text;
  };
  const image = (e: Entry) => (e.photo ? `<img alt="" src="data:${mime(e.photo.path)};base64,${base64(e.photo.data)}">` : "");
  const head = [...(photos ? [""] : []), ...shown.map((c) => escape(columnLabel(c)))].map((h) => `<th>${h}</th>`).join("");
  const rows = entries.map((e) => `<tr>${photos ? `<td>${image(e)}</td>` : ""}${shown.map((c) => `<td${/^\d{4}-\d\d-\d\d$/.test(inCell(cellOf(e, c))) ? " class=day" : ""}>${cell(cellOf(e, c), c)}</td>`).join("")}</tr>`).join("\n");
  return `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${PAGE_STYLE}</style></head>\n<body><h1>${escape(title)} <small>${entries.length}</small></h1>\n<div class="wide"><table><thead><tr>${head}</tr></thead><tbody>\n${rows}\n</tbody></table></div>\n</body></html>\n`;
}

const mime = (path: string): string => {
  const end = path.split(".").pop()?.toLowerCase() ?? "";
  return end === "jpg" ? "image/jpeg" : end === "svg" ? "image/svg+xml" : /^(jpeg|png|webp|gif|avif|bmp)$/.test(end) ? `image/${end}` : "application/octet-stream";
};
function base64(data: Uint8Array): string {
  let text = "";
  for (let i = 0; i < data.length; i += 0x8000) text += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(text);
}

/** Whether the notes themselves have to be read for this. */
export const needsText = (p: Plan): boolean =>
  formatInfo(p.format).fixed === true || p.sort === TEXT || (p.columns ?? []).includes(TEXT) || p.filters.some((f) => f.prop === TEXT);
export const needsPhotos = (p: Plan): boolean => p.format === "notes" || (p.photos && !formatInfo(p.format).fixed);
