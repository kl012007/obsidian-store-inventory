/** Barcodes, and texts from people and shops made ready to compare. */

function checkDigit(stem: string): string {
  // Counted from the right, so that it is the same for codes of every length.
  const sum = [...stem].reverse().reduce((n, c, i) => n + +c * (i % 2 ? 1 : 3), 0);
  return String((10 - (sum % 10)) % 10);
}
const isValid = (digits: string): boolean => checkDigit(digits.slice(0, -1)) === digits.at(-1);

/**
 * The number under a product's barcode: 13 digits, or 8 on small packages. American codes have 12, or 11 when a zero in
 * front got lost because it was read as a number. Cartons have 14, which start with a zero if they hold just the one.
 */
export function toGtin(input: unknown): string | null {
  const s = String(input ?? "").replace(/[\s-]/g, "");
  if (/^\d{8}$/.test(s) && isValid(s)) return s;
  if (typeof input === "number" && /^\d{7}$/.test(s)) return toGtin(`0${s}`);
  if (/^\d{14}$/.test(s) && isValid(s)) return s[0] === "0" ? s.slice(1) : s;
  if (!/^\d{11,13}$/.test(s)) return null;
  const ean = s.padStart(13, "0");
  return isValid(ean) ? ean : null;
}

/** What an item can be scanned by: a product's barcode, or a code of the shop's own, such as "TSHIRT-M" or "10042". */
export function toCode(input: unknown): string | null {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const known = toGtin(input);
  if (known) return known;
  const s = String(input).trim();
  // As long as a real one, so a digit is wrong or missing.
  if (/^\d{12,13}$/.test(s.replace(/[\s-]/g, ""))) return null;
  return /^[a-z\d][\x20-\x7e]{0,47}$/i.test(s) ? s : null;
}

/** The short form on small American packages, written out. */
export function fromUpcE(short: string): string | null {
  const [, system, d, last, check] = short.match(/^([01])(\d{5})(\d)(\d)$/) ?? [];
  if (!system) return null;
  const middle = "012".includes(last) ? `${d.slice(0, 2)}${last}0000${d.slice(2)}` : last === "3" ? `${d.slice(0, 3)}00000${d.slice(3)}` : last === "4" ? `${d.slice(0, 4)}00000${d[4]}` : `${d}0000${last}`;
  return toGtin(system + middle + check);
}

/** The code in what a camera read. A QR code can have it inside a web address, as newer packages do. */
export function codeIn(text: string): string | null {
  const known = toGtin(text) ?? toGtin(text.match(/(?:^|\/)01\/(\d{14})(?!\d)/)?.[1]);
  return known ?? (/^\w+:\/\/|^(?:wifi|mailto|tel|sms|geo|begin):|\n/i.test(text) ? null : toCode(text));
}

/** Lowercase letters and digits only, with Turkish letters folded, for comparing names. */
export function fold(s: string): string {
  return s
    .replace(/[İIı]/g, "i")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function httpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  const s = raw.startsWith("//") ? `https:${raw}` : raw.replace(/^http:/, "https:");
  return /^https:\/\/[^\s"'<>]+$/.test(s) ? s : undefined;
}
