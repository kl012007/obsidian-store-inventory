import { t } from "./words";
/** What gets written on everything that is scanned, such as which shelf or column it stands in. */
export interface Label {
  name: string;
  value: string;
}

/** Both the hub and the scanner can change labels. The higher number is the later change. */
export interface Labels {
  n: number;
  list: Label[];
  /** The store that its scans go to, on the device it scans for. */
  into?: string;
}

export const NO_LABELS: Labels = { n: 0, list: [] };

/** Properties that scanning must not overwrite. */
const TAKEN = new Set([
  "type", "title", "barcode", "sku", "category", "brand", "supplier", "unit", "photo", "url", "added", "received", "stock", "minstock", "sellprice", "buyprice", "vat", "soldas",
  "itemid", "orderid", "tags", "aliases", "cssclasses", "__proto__", "constructor", "prototype",
]);
export const canLabel = (name: string): boolean => /^[^\s:#[\]{}"'|>&*!%@`,][^\n:#[\]{}]{0,39}$/u.test(name) && !TAKEN.has(name.toLowerCase().trim());

/** From another device or from storage, so checked. */
export function readLabels(x: unknown): Labels | null {
  const { n, list, into } = (x ?? {}) as { n?: unknown; list?: unknown; into?: unknown };
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0 || !Array.isArray(list)) return null;
  const out: Label[] = [];
  for (const l of list.slice(0, 12) as Partial<Label>[]) {
    if (typeof l?.name !== "string" || typeof l.value !== "string" || !canLabel(l.name.trim())) continue;
    if (!out.some((o) => o.name === l.name?.trim())) out.push({ name: l.name.trim(), value: l.value.slice(0, 100) });
  }
  return { n, list: out, ...(typeof into === "string" && into.length <= 60 ? { into } : {}) };
}

/** Which of two to keep. Both devices choose the same, even if both changed at once. */
export const laterOf = (a: Labels, b: Labels): Labels =>
  a.n !== b.n ? (a.n > b.n ? a : b) : JSON.stringify([a.list, a.into]) > JSON.stringify([b.list, b.into]) ? a : b;

/** As properties, with numbers as numbers so that they sort well. Empty labels are left alone. */
export const labelProps = (list: Label[]): Record<string, string | number> =>
  Object.fromEntries(list.filter((l) => l.value.trim()).map((l) => [l.name, /^-?(0|[1-9]\d{0,8})$/.test(l.value.trim()) ? Number(l.value) : l.value.trim()]));

export const labelText = (list: Label[]): string => list.filter((l) => l.value.trim()).map((l) => `${t(l.name)} ${l.value.trim()}`).join(" · ");

/** The next column, shelf or box: "3" becomes "4", "A2" becomes "A3" and "B" becomes "C". */
export function step(value: string, by: 1 | -1): string {
  const digits = value.match(/^(.*?)(\d+)(\D*)$/);
  if (digits) {
    const next = Math.max(0, Number(digits[2]) + by);
    return digits[1] + String(next).padStart(digits[2].startsWith("0") ? digits[2].length : 1, "0") + digits[3];
  }
  if (/^[a-y]$/i.test(value) && by > 0) return String.fromCharCode(value.charCodeAt(0) + 1);
  if (/^[b-z]$/i.test(value) && by < 0) return String.fromCharCode(value.charCodeAt(0) - 1);
  return value || (by > 0 ? "1" : "");
}
