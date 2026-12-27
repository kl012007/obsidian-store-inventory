/** The part of syncing that has no Obsidian in it: hashing, planning and merging. */

export type Props = Record<string, unknown>;

/** An item or order as it travels between devices. */
export interface ItemRecord {
  id: string;
  /** File name without folder or extension. */
  name: string;
  props: Props;
  body: string;
  mtime: number;
}

/** Hash of the properties and hash of the text. */
export type Stamp = [props: string, body: string];
export type Index = Record<string, Stamp>;

/** A note as it was when two devices last agreed on it, with a hash per property to tell which ones changed since. */
export interface Base {
  s: Stamp;
  p: Record<string, string>;
}
export type Bases = Record<string, Base>;

/** An id to what the note looked like when it was deleted, if that is known. */
export type Tombstones = Record<string, { at: number; s?: Stamp }>;

export const same = (a?: Stamp, b?: Stamp): boolean => !!a && !!b && a[0] === b[0] && a[1] === b[1];
export const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** cyrb53: short and fast. Only used to notice changes, not for security. */
export function hash(s: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** The same value always gives the same text, whatever order its keys are in. Empty properties don't count. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Props;
    return `{${Object.keys(o).filter((k) => !blank(o[k])).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

const blank = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);
export const tidyBody = (s: string): string => s.replace(/\r\n?/g, "\n").trim();
export const stampOf = (r: Pick<ItemRecord, "props" | "body">): Stamp => [hash(canonical(r.props)), hash(tidyBody(r.body))];

/** Short, because there is one for every property of every note. */
const tiny = (v: unknown): string => hash(canonical(v)).slice(-7);

export function baseOf(r: Pick<ItemRecord, "props" | "body">): Base {
  return { s: stampOf(r), p: Object.fromEntries(Object.entries(r.props).filter(([, v]) => !blank(v)).map(([k, v]) => [k, tiny(v)])) };
}

/** Sent along with notes. If the devices remember different bases, for example after a lost message, neither can be trusted. */
export const baseTag = (b?: Base): string => (b ? hash(b.s.join()) : "");

export interface Plan {
  /** Notes to ask the other device for. */
  want: string[];
  /** Notes to move to the trash here. */
  remove: string[];
  /** Notes that are the same on both sides. */
  equal: string[];
}

export interface Side {
  notes: Index;
  dead: Tombstones;
  /** baseTag of every note that has a base. */
  tags: Record<string, string>;
}

/**
 * Compares both sides with what they looked like when they last agreed.
 * Each device makes its own plan, so a note changed only here is left to the other device to ask for.
 */
export function plan(mine: Side, theirs: Side, bases: Bases, deletions: boolean): Plan {
  const out: Plan = { want: [], remove: [], equal: [] };
  for (const [id, their] of Object.entries(theirs.notes)) {
    if (!has(mine.notes, id)) {
      // Deleted here: only bring it back if theirs isn't what was deleted.
      if (!has(mine.dead, id) || !same(mine.dead[id].s, their)) out.want.push(id);
    } else if (same(mine.notes[id], their)) out.equal.push(id);
    else {
      const agreed = has(bases, id) && theirs.tags[id] === baseTag(bases[id]);
      if (!agreed || !same(their, bases[id].s)) out.want.push(id);
    }
  }
  if (deletions) {
    for (const [id, { s }] of Object.entries(theirs.dead)) {
      // Only if this copy is exactly what was deleted there.
      if (!has(theirs.notes, id) && has(mine.notes, id) && same(mine.notes[id], s)) out.remove.push(id);
    }
  }
  return out;
}

export const OTHER_VERSION = "## Other version";

/**
 * Combines two versions. `base` is what both had when they last agreed, if both remember the same.
 * Gives the same result on both devices, and never drops text: if both sides
 * changed the note, the lines of both are kept.
 */
export function merge(a: ItemRecord, b: ItemRecord, base?: Base): ItemRecord {
  const newerFirst = a.mtime !== b.mtime ? a.mtime > b.mtime : canonical([a.props, a.body]) > canonical([b.props, b.body]);
  const [hi, lo] = newerFirst ? [a, b] : [b, a];
  const [h, l] = [baseOf(hi), baseOf(lo)];

  const props: Props = {};
  for (const k of new Set([...Object.keys(hi.props), ...Object.keys(lo.props)])) {
    const [ph, pl] = [has(h.p, k) ? h.p[k] : "", has(l.p, k) ? l.p[k] : ""];
    // A property that only the older side touched is still that side's to decide, removal included.
    const loOnly = !!base && ph === (has(base.p, k) ? base.p[k] : "");
    const hiOnly = !!base && pl === (has(base.p, k) ? base.p[k] : "");
    const from = ph === pl || hiOnly ? hi : loOnly || !ph ? lo : hi;
    if (has(from.props, k) && !blank(from.props[k])) props[k] = from.props[k];
  }

  const [bh, bl] = [h.s[1], l.s[1]];
  const body = bh === bl || bl === base?.s[1] ? hi.body : bh === base?.s[1] ? lo.body : joinBodies(hi.body, lo.body);
  return { id: hi.id, name: hi.name, mtime: hi.mtime, props, body };
}

/**
 * Keeps every line of both texts. Shared lines appear once, in place, and lines
 * only one side has go where that side had them. Joining the result with either
 * text again changes nothing, so both devices settle on the same note.
 */
function joinBodies(hi: string, lo: string): string {
  const [h, l] = [tidyBody(hi).split("\n"), tidyBody(lo).split("\n")];
  let start = 0;
  while (start < h.length && start < l.length && h[start] === l[start]) start++;
  let end = 0;
  while (end < h.length - start && end < l.length - start && h[h.length - 1 - end] === l[l.length - 1 - end]) end++;
  const [a, b] = [h.slice(start, h.length - end), l.slice(start, l.length - end)];
  if (a.length * b.length > 4_000_000) return `${h.join("\n")}\n\n${OTHER_VERSION}\n\n${l.join("\n")}\n`;

  // Longest common run of lines, then a walk through both sides along it.
  const w = b.length + 1;
  const best = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      best[i * w + j] = a[i] === b[j] ? best[(i + 1) * w + j + 1] + 1 : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
    }
  }
  const mid: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      mid.push(a[i++]);
      j++;
    } else if (j >= b.length || (i < a.length && best[(i + 1) * w + j] >= best[i * w + j + 1])) mid.push(a[i++]);
    else mid.push(b[j++]);
  }
  return `${[...h.slice(0, start), ...mid, ...h.slice(h.length - end)].join("\n")}\n`;
}

/** LAN Link carries at most 60 KB per message, so longer ones are cut into parts. */
const PART = 14_000;
export const MAX_PARTS = 400;

export type Part = { t: "part"; k: string; i: number; n: number; d: string };

export function toParts(msg: { t: string }, key: string): ({ t: string } | Part)[] {
  const text = JSON.stringify(msg);
  if (text.length <= PART) return [msg];
  const n = Math.ceil(text.length / PART);
  if (n > MAX_PARTS) throw new Error("This note is too long to sync");
  return Array.from({ length: n }, (_, i) => ({ t: "part", k: key, i, n, d: text.slice(i * PART, (i + 1) * PART) }));
}

/** Puts parts back together. Only a few messages can be incomplete at once, so a broken peer can't fill the memory. */
export class Joiner {
  private open = new Map<string, string[]>();

  add(p: Record<string, unknown>): unknown {
    const { k, i, n, d } = p as Partial<Part>;
    if (typeof k !== "string" || typeof d !== "string" || !Number.isInteger(i) || !Number.isInteger(n)) return null;
    if (n! < 1 || n! > MAX_PARTS || i! < 0 || i! >= n!) return null;
    const parts = this.open.get(k) ?? [];
    this.open.set(k, parts);
    if (this.open.size > 8) this.open.delete(this.open.keys().next().value as string);
    parts[i!] = d;
    if (Object.keys(parts).length < n!) return null;
    this.open.delete(k);
    try {
      return JSON.parse(parts.join(""));
    } catch {
      return null;
    }
  }

  clear(): void {
    this.open.clear();
  }
}

/** Checks a note that came from the other device. Returns null if anything is off. */
export function parseRecord(x: unknown): ItemRecord | null {
  if (!x || typeof x !== "object") return null;
  const { id, name, props, body, mtime } = x as Partial<ItemRecord>;
  if (typeof id !== "string" || !id || id === "__proto__" || id.length > 300) return null;
  if (typeof name !== "string" || typeof body !== "string" || typeof mtime !== "number" || !Number.isFinite(mtime)) return null;
  if (!props || typeof props !== "object" || Array.isArray(props) || !shallow(props)) return null;
  const clean: Props = {};
  for (const [k, v] of Object.entries(props)) if (k !== "__proto__" && !blank(v)) clean[k] = v;
  return { id, name: safeName(name), props: clean, body, mtime };
}

const shallow = (v: unknown, left = 8): boolean => !v || typeof v !== "object" || (left > 0 && Object.values(v).every((x) => shallow(x, left - 1)));

/** A file name that works on every system, with no folders and no hidden files. */
export function safeName(s: string): string {
  const clean = s.replace(/[\x00-\x1f\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").replace(/^[.\s]+/, "");
  // Phones allow 255 bytes, and Turkish letters take two each. Some room is left for " (Author)" and ".md".
  let name = "";
  let bytes = 0;
  for (const c of clean) {
    const code = c.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes > 200) break;
    name += c;
  }
  name = name.replace(/[.\s]+$/, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) name += " (title)"; // reserved by Windows
  return name || "Untitled";
}
