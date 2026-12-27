import { unzipSync } from "fflate";
import { fold, httpsUrl, toCode, toGtin } from "./codes";
import { columnLabel } from "./export";
import { readCsv } from "./files/csv";
import { readSqlite } from "./files/sqlite";
import { readText, Sheet } from "./files/table";
import { readXlsx } from "./files/xlsx";
import { barcodeOf, ITEM, ItemData, readItem } from "./item";
import { canLabel } from "./labels";
import { parseCount, parseMoney } from "./money";
import { parseRate } from "./order";
import type { Props } from "./sync-core";
import { BLOCK, splitNote } from "./template";
import { inEnglish, inLanguage, locale, small, t } from "./words";

/** One item from a file, ready to be put in the store. */
export interface Incoming {
  /** As they would stand in its note. How many there are stands in `received`. */
  props: Props;
  /** The whole text of the note. */
  body?: string;
  notes?: string;
  description?: string;
  /** An address, or the name of a picture that came with the file. */
  photo?: string;
  picture?: Uint8Array;
}

export interface Opened {
  sheets: ImportSheet[];
  /** Pictures from a zip, by their path there. */
  pictures: Map<string, Uint8Array>;
}

export interface ImportSheet extends Sheet {
  on: boolean;
  /** What each column becomes: a field, "keep:" and the name of a property, or nothing. */
  fields: string[];
}

export const TARGETS: Record<string, string> = {
  title: "Name", barcode: "Barcode", sku: "Stock code", category: "Category", brand: "Brand", supplier: "Supplier", unit: "Unit", location: "Location",
  stock: "In stock", minStock: "Low stock at", sellPrice: "Sell price", buyPrice: "Buy price", vat: "VAT %",
  description: "Description", notes: "Notes", photo: "Photo", url: "Link", body: "Text of the note", itemId: "Item ID",
};

/** Names of columns, in English and Turkish, without accents and signs. */
const NAMES: Record<string, string> = Object.fromEntries([
  ...Object.entries({
    title: "title|name|item|item name|product|product name|article|goods|ad|adi|isim|urun|urun adi|urunun adi|malzeme|malzeme adi|stok adi|mal|mal adi|cesit|baslik",
    barcode: "barcode|bar code|barcode number|ean|ean13|ean 13|upc|upc ean|gtin|barkod|barkodu|barkod no|barkod numarasi|urun barkodu",
    sku: "sku|stock code|item code|product code|item number|item no|article number|code|ref|reference|stok kodu|urun kodu|malzeme kodu|kod|kodu|referans",
    category: "category|categories|group|department|product group|type|kategori|kategorisi|grup|urun grubu|reyon|tur|cesidi",
    brand: "brand|make|manufacturer|marka|markasi|uretici",
    supplier: "supplier|vendor|distributor|wholesaler|tedarikci|toptanci|satici|firma|dagitici",
    unit: "unit|units|uom|unit of measure|birim|birimi|olcu birimi|olcu",
    location: "location|shelf|bin|place|aisle|warehouse|konum|konumu|yer|yeri|raf|raf no|depo|bolum",
    stock: "stock|in stock|on hand|quantity|qty|count|amount|stock quantity|stok|stok adedi|stok miktari|stokta|mevcut|mevcut stok|adet|adedi|miktar|miktari|kalan",
    minStock: "low stock|minstock|min stock|minimum stock|minimum|reorder level|reorder point|low stock threshold|kritik stok|kritik seviye|minimum stok|min stok|asgari stok|en az",
    sellPrice: "sell price|sellprice|selling price|sale price|retail price|price|unit price|fiyat|fiyati|satis fiyati|satis|birim fiyat|birim fiyati|etiket fiyati|perakende fiyati",
    buyPrice: "buy price|buyprice|buying price|purchase price|cost|cost price|unit cost|wholesale price|alis|alis fiyati|maliyet|maliyeti|toptan fiyati|gelis fiyati",
    vat: "vat|vat rate|tax|tax rate|kdv|kdv orani|vergi|vergi orani",
    description: "description|details|aciklama|aciklamasi|tanim|detay",
    notes: "notes|note|comment|comments|remarks|not|notlar|notu",
    body: "text",
    photo: "photo|photo url|photoimage|photo image|image|image url|picture|thumbnail|foto|fotograf|fotografi|resim|resmi|gorsel",
    url: "url|link|web page|website|baglanti|web sayfasi",
    itemId: "itemid",
  }).flatMap(([field, list]) => list.split("|").map((name) => [name, field])),
  // As they are called here, in both languages, so that an export can be read back.
  ...(["en", "tr"] as const).flatMap((l) => inLanguage(l, () => Object.keys(TARGETS).filter((f) => f !== "body" && f !== "notes" && f !== "description").flatMap((f) => [[fold(t(TARGETS[f])), f], [fold(columnLabel(f)), f]]))),
]);

/** Only what is worked out from the others. */
const NOISE = /^(ever received|received|sold as|added|note name|id)$/;

// Opening a file

const isRowOfNames = (line: string[]): boolean => !line.some((c) => toGtin(c)) && line.some((c) => NAMES[fold(c)]);

/** `own` are the names of properties that notes here have already. */
export function openFile(name: string, data: Uint8Array, own: string[] = []): Opened {
  const pictures = new Map<string, Uint8Array>();
  const sheets = read(name, data, pictures, 0).filter((s) => s.rows.length);
  const ready = sheets.map((s): ImportSheet => {
    const fields = s.columns.map((c, i) => target(c, s.rows.slice(0, 200).map((r) => r[i]), own));
    return { ...s, fields, on: fields.includes("title") || fields.includes("barcode") };
  });
  // Without any names of columns at all, the first one has to be the name.
  if (ready.length === 1 && !ready[0].on && ready[0].fields.length) {
    ready[0].on = true;
    if (ready[0].fields.every((f) => !f || f.startsWith("keep:"))) ready[0].fields[0] = "title";
  }
  return { sheets: ready, pictures };
}

function read(path: string, data: Uint8Array, pictures: Map<string, Uint8Array>, depth: number): Sheet[] {
  const name = path.split("/").pop()?.replace(/\.[^.]*$/, "") ?? path;
  const start = String.fromCharCode(...data.subarray(0, 16));
  if (start.startsWith("SQLite format 3")) return readSqlite(data);
  if (start.startsWith("\xd0\xcf\x11\xe0")) throw new Error(t("This is an old Excel file (.xls). Open it in Excel or Google Sheets and save it as .xlsx or .csv."));
  if (start.startsWith("%PDF") || imageLike(start)) throw new Error(t("Lists in a PDF or a picture can't be read."));
  if (start.startsWith("PK")) {
    if (depth > 1) return [];
    let total = 0;
    const files = unzipSync(data, {
      filter: (f) => {
        total += f.originalSize;
        if (total > 1_500_000_000) throw new Error(t("This zip is too big to open."));
        return !f.name.endsWith("/") && !/(^|\/)(__MACOSX|\.[^/]+)(\/|$)/.test(f.name);
      },
    });
    if (files["xl/workbook.xml"]) return readXlsx(files);
    if (files["content.xml"] && files.mimetype) throw new Error(t("Save this LibreOffice file as .xlsx or .csv first."));
    const paths = Object.keys(files);
    for (const p of paths) if (/\.(jpe?g|png|webp|gif)$/i.test(p)) pictures.set(p, files[p]);
    const notes = paths.filter((p) => /\.md$/i.test(p)).map((p) => ({ path: p, text: readText(files[p]) }));
    const tables = paths.filter((p) => /\.(csv|tsv|txt|json|xlsx|sqlite3?|db)$/i.test(p));
    return [...notesToSheet(notes), ...tables.flatMap((p) => read(p, files[p], pictures, depth + 1))];
  }
  const text = readText(data);
  if (/^\s*[[{]/.test(text.replace(/^\ufeff/, "")) && !/\.(csv|tsv|txt)$/i.test(path)) return readJson(text, name);
  if (/\.md$/i.test(path)) {
    const sheet = notesToSheet([{ path, text }]);
    if (sheet.length) return sheet;
    throw new Error(t("This note isn't about an item of a store."));
  }
  if (/^\s*</.test(text) || text.includes("\0")) throw new Error(t("This kind of file can't be read. Try Excel (.xlsx), CSV, JSON, SQLite or a zip of notes."));
  return [readCsv(text, name, isRowOfNames)];
}

const imageLike = (start: string): boolean => /^(\x89PNG|\xff\xd8|GIF8|RIFF)/.test(start);

function readJson(text: string, name: string): Sheet[] {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\ufeff/, ""));
  } catch {
    throw new Error(t("This JSON has a mistake in it, so it can't be read."));
  }
  const isRow = (x: unknown): x is Props => !!x && typeof x === "object" && !Array.isArray(x);
  const lists = Array.isArray(json) ? [[name, json] as const] : isRow(json) ? Object.entries(json).filter((e): e is [string, unknown[]] => Array.isArray(e[1])) : [];
  return lists.flatMap(([title, list]) => {
    const rows = list.map((x) => (typeof x === "string" || typeof x === "number" ? { [toCode(x) ? "barcode" : "title"]: x } : x)).filter(isRow);
    return rows.length ? [fromRows(title, rows)] : [];
  });
}

function fromRows(name: string, rows: Props[]): Sheet {
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return { name, columns, rows: rows.map((r) => columns.map((c) => (Object.prototype.hasOwnProperty.call(r, c) ? r[c] : null))) };
}

/** Notes from this plugin, here or in another vault. */
function notesToSheet(notes: { path: string; text: string }[]): Sheet[] {
  const rows = notes.flatMap(({ path, text }): Props[] => {
    try {
      const { props, body } = splitNote(text);
      return props.type === ITEM ? [{ title: path.split("/").pop()?.replace(/\.md$/i, ""), ...props, type: undefined, text: body }] : [];
    } catch {
      return []; // a mistake in its properties
    }
  });
  return rows.length ? [fromRows("Notes", rows)] : [];
}

// What the columns mean

function target(column: string, sample: unknown[], all: string[]): string {
  const head = fold(column);
  // An export here writes "Column" for a property called "column".
  const english = inEnglish(column);
  const own = all.find((p) => p === column) ?? all.find((p) => [column, english].includes(inLanguage("en", () => columnLabel(p))));
  if (NOISE.test(fold(english))) return "";
  const known = NAMES[head] ?? NAMES[fold(english)];
  if (known) return known;
  const filled = sample.filter((v) => v !== null && v !== undefined && v !== "");
  if (!filled.length) return "";
  // No names, so the values have to tell.
  if (/^column \d+$/.test(head)) return filled.filter((v) => toGtin(v)).length > filled.length / 2 ? "barcode" : "";
  const name = own ?? (/^\p{Lu}\P{Lu}*$/u.test(english) ? small(english).replace(/\u0307/g, "") : english).trim();
  return canLabel(name) || ["tags", "aliases"].includes(name) ? `keep:${name}` : "";
}

// Rows to items

const isEmpty = (v: unknown): boolean => v === null || v === undefined || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);
const asText = (v: unknown): string => (Array.isArray(v) ? v.join(", ") : v && typeof v === "object" ? JSON.stringify(v) : String(v ?? "")).trim();

const LONG = /^\d[.,]\d+e\+?1[0-3]$/i;

/** Turns the rows of a table into items. `bad` counts barcodes that a spreadsheet has shortened beyond repair. */
export function toItems(sheet: ImportSheet, pictures: Opened["pictures"] = new Map()): { items: Incoming[]; bad: number } {
  const { fields, rows } = sheet;
  let bad = 0;
  const columnsFor = (field: string) => fields.flatMap((f, i) => (f === field ? [i] : []));

  const items = rows.flatMap((row): Incoming[] => {
    /** The first column for a field that has something in it. */
    const get = (field: string): unknown => columnsFor(field).map((i) => row[i]).find((v) => !isEmpty(v) && !(v instanceof Uint8Array));
    const text = (field: string) => asText(get(field)) || undefined;
    const codes = columnsFor("barcode").map((i) => row[i]).filter((v) => !isEmpty(v));
    const barcode = codes.map(codeFrom).find(Boolean) ?? null;
    if (!barcode && codes.some((v) => LONG.test(asText(v)))) bad++;
    let title = text("title")?.replace(/^\[\[|\]\]$/g, "");
    // In a list of barcodes, what isn't one is most likely a name.
    if (!title && !barcode) title = codes.map(asText).find((s) => /\p{L}{2}/u.test(s) && !LONG.test(s));
    if (!title && !barcode) return [];
    if (title && !barcode && !codes.length && toGtin(title)) return toItems({ ...sheet, fields: fields.map((f) => (f === "title" ? "barcode" : f)), rows: [row] }, pictures).items;

    const props: Props = {};
    const put = (key: string, v: unknown) => {
      if (!isEmpty(v)) props[key] = v;
    };
    put("title", title);
    put("barcode", barcode);
    for (const f of ["sku", "category", "brand", "supplier", "unit", "location", "itemId"]) put(f, text(f));
    put("url", httpsUrl(text("url")));
    const [stock, low] = [parseCount(get("stock"), locale()), parseCount(get("minStock"), locale())];
    put("received", isEmpty(get("stock")) ? null : stock);
    put("minStock", isEmpty(get("minStock")) ? null : low);
    put("sellPrice", parseMoney(get("sellPrice"))?.price);
    put("buyPrice", parseMoney(get("buyPrice"))?.price);
    if (!isEmpty(get("vat"))) put("vat", parseRate(asText(get("vat"))));
    fields.forEach((f, i) => f.startsWith("keep:") && !(row[i] instanceof Uint8Array) && !(f.slice(5) in props) && put(f.slice(5), numeric(row[i])));

    const photo = text("photo")?.replace(/^!?\[\[|\]\]$/g, "").split("|")[0];
    const picture = columnsFor("photo").map((i) => row[i]).find((v): v is Uint8Array => v instanceof Uint8Array && v.length > 0) ?? (photo ? pictureFor(photo, pictures) : undefined);
    return [{ props, body: text("body"), notes: text("notes"), description: text("description"), photo: httpsUrl(photo), picture }];
  });
  return { items, bad };
}

/** As labels from the scanner do, so that they sort well. */
const numeric = (v: unknown): unknown => (typeof v === "string" && /^-?(0|[1-9]\d{0,8})$/.test(v.trim()) ? Number(v) : v);

/** Spreadsheets drop zeros at the start, and some programs wrap codes in signs so that they don't. */
function codeFrom(v: unknown): string | null {
  const s = asText(v).replace(/^="?|["[\]]/g, "").trim();
  for (const part of [s, ...s.split(/[\s,;/|]+/)]) {
    const code = toGtin(part) ?? (/^\d{9,10}$/.test(part) ? toGtin(part.padStart(12, "0")) : /^\d{5,7}$/.test(part) ? toGtin(part.padStart(8, "0")) : null);
    if (code) return code;
  }
  // A code of the store's own, but not the name of something that ended up in the wrong column.
  return /\d/.test(s) && !/\s/.test(s) && !LONG.test(s) ? toCode(s) : null;
}

const pictureFor = (photo: string, pictures: Map<string, Uint8Array>): Uint8Array | undefined => {
  const file = photo.split("/").pop();
  return pictures.get(photo) ?? [...pictures].find(([path]) => path.endsWith(`/${photo}`) || path.split("/").pop() === file)?.[1];
};

// Into a note

/** What is said about it, apart from the stock and the prices. */
export function toItem({ props, description, photo }: Incoming): ItemData {
  const item: ItemData = { ...readItem(props, ""), barcode: barcodeOf(props) ?? undefined, description, ...(photo ? { photos: [photo] } : {}) };
  return Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined && v !== ""));
}

/** Puts what someone wrote under its heading, after what is there. Nothing gets written twice. */
export function putUnder(body: string, heading: string, text: string | undefined): string {
  if (!text || body.includes(text)) return body;
  const lines = body.trimEnd().split("\n");
  // The template may have been made in the other language.
  const same = [heading, inLanguage("tr", () => t(heading))].join("|");
  const at = lines.findIndex((l) => new RegExp(`^#{1,6}\\s+(?:${same})\\s*$`, "i").test(l));
  if (at < 0) return `${lines.join("\n")}\n\n## ${t(heading)}\n\n${text}\n`.trimStart();
  const next = lines.findIndex((l, i) => i > at && /^#{1,6}\s/.test(l));
  const [before, after] = next < 0 ? [lines, []] : [lines.slice(0, next), lines.slice(next)];
  return [before.join("\n").trimEnd(), "", text, ...(after.length ? ["", ...after] : [""])].join("\n").replace(/\n*$/, "\n");
}

export const bodyFor = (item: Incoming, made: string): string => {
  const body = item.body === undefined ? made : new RegExp(`^\`\`\`${BLOCK}\\b`, "m").test(item.body) ? item.body : `\`\`\`${BLOCK}\n\`\`\`\n\n${item.body}\n`;
  return putUnder(body, "Notes", item.notes);
};

export type Clash = "fill" | "update" | "skip" | "count";

/** What changes on something that is there already. What was written in the note always stays. */
export function changesFor(have: Props, item: Incoming, how: Clash): Props {
  const out: Props = {};
  for (const [k, v] of Object.entries(item.props)) {
    if (["type", "photo", "itemId", "added"].includes(k) || (k === "barcode" && !isEmpty(have[k]))) continue;
    if ((how === "update" || isEmpty(have[k])) && JSON.stringify(have[k]) !== JSON.stringify(v)) out[k] = v;
  }
  return out;
}
