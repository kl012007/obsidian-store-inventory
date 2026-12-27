import { Cell, Sheet, Table, unique, utf8 } from "./table";
import { t } from "../words";

// Writes and reads the SQLite file format itself (https://www.sqlite.org/fileformat2.html).
// The real SQLite would make the plugin twice as big, and only these few parts of it are needed.

const PAGE = 4096;
const LEAF = 13;
const INNER = 5;
/** Longer rows keep the rest in pages of their own. */
const MOST = PAGE - 35;
const LEAST = Math.floor(((PAGE - 12) * 32) / 255) - 23;

export function writeSqlite(tables: Table[]): Uint8Array {
  const pages: Uint8Array[] = [new Uint8Array(PAGE)]; // the first one is filled in last
  const schema = tables.map(({ name, columns, rows }): Cell[] => {
    const names = unique(columns, ["id"]);
    const types = columns.map((_, x) => typeOf(rows.map((r) => r[x])));
    const root = tree(pages, rows.map((r) => [null, ...r.map((c, x) => convert(c, types[x]))]), types);
    const sql = `CREATE TABLE ${quote(name)} (\n  "id" INTEGER PRIMARY KEY${names.map((n, x) => `,\n  ${quote(n)} ${types[x]}`).join("")}\n)`;
    return ["table", name, name, root, sql];
  });
  tree(pages, schema, [], true);

  const head = new DataView(pages[0].buffer);
  pages[0].set(utf8("SQLite format 3\0"));
  head.setUint16(16, PAGE);
  pages[0].set([1, 1, 0, 64, 32, 32], 18);
  for (const [at, value] of [[24, 1], [28, pages.length], [40, 1], [44, 4], [56, 1], [92, 1], [96, 3_045_000]]) head.setUint32(at, value);
  const file = new Uint8Array(pages.length * PAGE);
  pages.forEach((p, i) => file.set(p, i * PAGE));
  return file;
}

type Type = "INTEGER" | "REAL" | "TEXT" | "BLOB";

function typeOf(cells: Cell[]): Type {
  const all = cells.filter((c) => c !== null);
  if (all.length && all.every((c) => c instanceof Uint8Array)) return "BLOB";
  if (all.length && all.every((c) => typeof c === "boolean" || Number.isSafeInteger(c))) return "INTEGER";
  return all.length && all.every((c) => typeof c === "number") ? "REAL" : "TEXT";
}

function convert(cell: Cell, type: Type): Cell {
  if (cell === null || cell instanceof Uint8Array) return cell;
  return type === "TEXT" ? String(cell) : Number(cell);
}

const quote = (name: string): string => `"${name.replace(/\0/g, "").replace(/"/g, '""')}"`;

/** Puts rows into pages, with pages above them that say where to find which row. Returns the number of the top one. */
function tree(pages: Uint8Array[], rows: Cell[][], types: Type[], first = false): number {
  const cells = rows.map((row, i) => {
    const data = record(row, types);
    return { key: i + 1, bytes: join([varint(data.length), varint(i + 1), spill(pages, data)]) };
  });
  // The first page of the file starts with a header, so less fits there.
  const start = first ? 100 : 0;
  const add = (type: number, list: Uint8Array[], right = 0): number => {
    pages.push(page(type, list, right, 0));
    return pages.length;
  };
  const size = (list: { bytes: Uint8Array }[]) => list.reduce((n, c) => n + c.bytes.length + 2, 0);
  if (size(cells) <= PAGE - start - 8) {
    const list = cells.map((c) => c.bytes);
    if (!first) return add(LEAF, list);
    pages[0] = page(LEAF, list, 0, start);
    return 1;
  }
  let level = fill(cells, (c) => c.bytes.length + 2, PAGE - 8).map((group) => ({ key: group[group.length - 1].key, page: add(LEAF, group.map((c) => c.bytes)) }));
  for (;;) {
    // Each page above holds the last row number of all its parts but one, which is at the right.
    const inner = (group: typeof level) => group.slice(0, -1).map((c) => join([uint32(c.page), varint(c.key)]));
    const right = (group: typeof level) => group[group.length - 1].page;
    if (level.length * 11 <= PAGE - start - 12) {
      if (!first) return add(INNER, inner(level), right(level));
      pages[0] = page(INNER, inner(level), right(level), start);
      return 1;
    }
    const groups = fill(level, () => 11, PAGE - 12);
    const last = groups[groups.length - 1];
    if (last.length === 1) last.unshift(groups[groups.length - 2].pop() as (typeof level)[number]);
    level = groups.map((g) => ({ key: g[g.length - 1].key, page: add(INNER, inner(g), right(g)) }));
  }
}

function fill<T>(items: T[], size: (item: T) => number, room: number): T[][] {
  const groups: T[][] = [[]];
  let used = 0;
  for (const item of items) {
    if (used + size(item) > room) {
      groups.push([]);
      used = 0;
    }
    groups[groups.length - 1].push(item);
    used += size(item);
  }
  return groups;
}

function page(type: number, cells: Uint8Array[], right: number, start: number): Uint8Array {
  const bytes = new Uint8Array(PAGE);
  const view = new DataView(bytes.buffer);
  const head = type === INNER ? 12 : 8;
  let end = PAGE;
  cells.forEach((c, i) => {
    end -= c.length;
    bytes.set(c, end);
    view.setUint16(start + head + i * 2, end);
  });
  bytes[start] = type;
  view.setUint16(start + 3, cells.length);
  view.setUint16(start + 5, end);
  if (type === INNER) view.setUint32(start + 8, right);
  return bytes;
}

/** The part of a row that stays in its page, followed by where the rest is. */
function spill(pages: Uint8Array[], data: Uint8Array): Uint8Array {
  if (data.length <= MOST) return data;
  const part = LEAST + ((data.length - LEAST) % (PAGE - 4));
  const here = part <= MOST ? part : LEAST;
  const next = pages.length + 1;
  for (let at = here; at < data.length; at += PAGE - 4) {
    const bytes = new Uint8Array(PAGE);
    const more = at + PAGE - 4 < data.length;
    bytes.set(uint32(more ? pages.length + 2 : 0));
    bytes.set(data.subarray(at, at + PAGE - 4), 4);
    pages.push(bytes);
  }
  return join([data.subarray(0, here), uint32(next)]);
}

/** One row: first what type and length each value has, then the values. */
function record(cells: Cell[], types: Type[]): Uint8Array {
  const values = cells.map((c, i): [number, Uint8Array] => {
    if (c === null) return [0, new Uint8Array()];
    if (c instanceof Uint8Array) return [12 + c.length * 2, c];
    if (typeof c === "string") {
      const bytes = utf8(c.replace(/\0/g, ""));
      return [13 + bytes.length * 2, bytes];
    }
    const view = new DataView(new ArrayBuffer(8));
    const n = Number(c);
    if (types[i - 1] === "REAL") {
      view.setFloat64(0, n);
      return [7, new Uint8Array(view.buffer)];
    }
    view.setBigInt64(0, BigInt(n));
    return [6, new Uint8Array(view.buffer)];
  });
  const kinds = join(values.map(([kind]) => varint(kind)));
  // The length counts itself too.
  let length = kinds.length + 1;
  if (varint(length).length > 1) length = kinds.length + varint(kinds.length + 2).length;
  return join([varint(length), kinds, ...values.map(([, bytes]) => bytes)]);
}

/** Seven bits at a time, with a mark on all but the last. */
function varint(n: number): Uint8Array {
  const out = [n % 128];
  for (let rest = Math.floor(n / 128); rest > 0; rest = Math.floor(rest / 128)) out.unshift((rest % 128) | 128);
  return Uint8Array.from(out);
}

const uint32 = (n: number): Uint8Array => Uint8Array.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The tables of a database, up to `most` rows of each. */
export function readSqlite(file: Uint8Array, most = 50_000): Sheet[] {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (new TextDecoder().decode(file.subarray(0, 15)) !== "SQLite format 3") throw new Error(t("This isn't a SQLite database"));
  const size = view.getUint16(16) === 1 ? 65536 : view.getUint16(16);
  const usable = size - file[20];
  const text = new TextDecoder(({ 2: "utf-16le", 3: "utf-16be" } as Record<number, string>)[view.getUint32(56)] ?? "utf-8");

  /** A number and where the next thing starts. */
  const number = (at: number): [number, number] => {
    let n = 0;
    for (let i = 0; i < 8; i++) {
      n = n * 128 + (file[at + i] & 127);
      if (file[at + i] < 128) return [n, at + i + 1];
    }
    // Nine bytes are only needed for negative ones.
    let big = 0n;
    for (let i = 0; i < 8; i++) big = (big << 7n) | BigInt(file[at + i] & 127);
    return [Number(BigInt.asIntN(64, (big << 8n) | BigInt(file[at + 8]))), at + 9];
  };
  const payload = (at: number, length: number): Uint8Array => {
    if (length > file.length) throw new Error(t("This database is damaged"));
    const limit = usable - 35;
    if (length <= limit) return file.subarray(at, at + length);
    const least = Math.floor(((usable - 12) * 32) / 255) - 23;
    const part = least + ((length - least) % (usable - 4));
    let have = part <= limit ? part : least;
    const out = new Uint8Array(length);
    out.set(file.subarray(at, at + have));
    for (let next = view.getUint32(at + have); have < length; ) {
      if (!next) throw new Error(t("This database is damaged"));
      const from = (next - 1) * size;
      const piece = file.subarray(from + 4, from + 4 + Math.min(usable - 4, length - have));
      out.set(piece, have);
      have += piece.length;
      next = view.getUint32(from);
    }
    return out;
  };
  const values = (row: Uint8Array): unknown[] => {
    const data = new DataView(row.buffer, row.byteOffset, row.byteLength);
    const own = (at: number): [number, number] => {
      let n = 0;
      for (let i = 0; ; i++) {
        n = n * 128 + (row[at + i] & 127);
        if (!(row[at + i] & 128)) return [n, at + i + 1];
      }
    };
    let [end, at] = own(0);
    const kinds: number[] = [];
    while (at < end) {
      const [kind, next] = own(at);
      kinds.push(kind);
      at = next;
    }
    return kinds.map((kind) => {
      const from = end;
      end += kind >= 12 ? Math.floor((kind - 12) / 2) : [0, 1, 2, 3, 4, 6, 8, 8, 0, 0][kind];
      switch (kind) {
        case 0: return null;
        case 1: return data.getInt8(from);
        case 2: return data.getInt16(from);
        case 3: return data.getInt8(from) * 65536 + data.getUint16(from + 1);
        case 4: return data.getInt32(from);
        case 5: return data.getInt16(from) * 4294967296 + data.getUint32(from + 2);
        case 6: return Number(data.getBigInt64(from));
        case 7: return data.getFloat64(from);
        case 8: return 0;
        case 9: return 1;
        default: return kind % 2 ? text.decode(row.subarray(from, end)) : row.slice(from, end);
      }
    });
  };
  const read = (root: number): { key: number; row: unknown[] }[] => {
    const rows: { key: number; row: unknown[] }[] = [];
    const seen = new Set<number>();
    const visit = (page: number): void => {
      if (seen.has(page) || rows.length >= most) return;
      seen.add(page);
      const from = (page - 1) * size;
      const head = from + (page === 1 ? 100 : 0);
      const inner = file[head] === INNER;
      if (!inner && file[head] !== LEAF) return;
      for (let i = 0; i < view.getUint16(head + 3) && rows.length < most; i++) {
        const cell = from + view.getUint16(head + (inner ? 12 : 8) + i * 2);
        if (inner) visit(view.getUint32(cell));
        else {
          const [length, second] = number(cell);
          const [key, at] = number(second);
          rows.push({ key, row: values(payload(at, length)) });
        }
      }
      if (inner) visit(view.getUint32(head + 8));
    };
    visit(root);
    return rows;
  };

  return read(1).flatMap(({ row: [type, name, , root, sql] }): Sheet[] => {
    if (type !== "table" || !root || String(name).startsWith("sqlite_") || /\)\s*(strict\s*,\s*)?without\s+rowid/i.test(String(sql))) return [];
    const columns = columnsIn(String(sql));
    const key = columns.findIndex((c) => c.key);
    const rows = read(Number(root)).map(({ key: id, row }) => columns.map((_, i) => (i === key ? id : (row[i] ?? null))));
    return [{ name: String(name), columns: columns.map((c) => c.name), rows }];
  });
}

/** The columns in a CREATE TABLE. The one that is the row's number isn't kept in the row. */
function columnsIn(sql: string): { name: string; key: boolean }[] {
  const parts: string[] = [""];
  let [depth, quote] = [0, ""];
  for (const c of sql.replace(/--.*$|\/\*[\s\S]*?\*\//gm, " ").replace(/^[^(]*\(/, (head) => (/["[`]/.test(head) ? head : "("))) {
    if (quote) {
      if (c === quote) quote = "";
    } else if (`"'\``.includes(c)) quote = c;
    else if (c === "[") quote = "]";
    else if (c === "(" && ++depth === 1) {
      parts.splice(0, parts.length, "");
      continue;
    } else if (c === ")" && !--depth) break;
    else if (c === "," && depth === 1) {
      parts.push("");
      continue;
    }
    parts[parts.length - 1] += c;
  }
  return parts.map((p) => p.trim()).filter((p) => p && !/^(primary\s+key|unique|check|foreign\s+key|constraint)\b/i.test(p)).map((p) => {
    const [, a, b, c, d] = p.match(/^(?:"((?:[^"]|"")*)"|`([^`]*)`|\[([^\]]*)\]|([^\s(]+))/) ?? [];
    return { name: a?.replace(/""/g, '"') ?? b ?? c ?? d ?? "", key: /^\S+\s+integer\s+primary\s+key\b(?!\s+desc)/i.test(p.replace(/^("([^"]|"")*"|`[^`]*`|\[[^\]]*\])/, "x")) };
  });
}
