/** What tells two versions of a note apart and puts them together. LAN Link does the rest of syncing. */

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

/** A note as it was when two devices last agreed on it, with a hash per property to tell which ones changed since. */
export interface Base {
  s: Stamp;
  p: Record<string, string>;
}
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

/** Checks a item that came from the other device. Returns null if anything is off. */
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
  // Phones allow 255 bytes, and Turkish letters take two each. Some room is left for " (Brand)" and ".md".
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
