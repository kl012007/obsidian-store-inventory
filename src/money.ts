/** Amounts of money, and amounts of things. */

/** The ones to choose from. Any other code works too, if it was typed in a note or a file. */
export const CURRENCIES = ["TRY", "EUR", "USD", "GBP", "JPY", "CHF", "CAD", "AUD", "AZN", "RUB", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "RON", "BGN", "UAH", "SAR", "AED", "INR", "CNY", "KRW", "BRL", "MXN"];

const SIGNS: [RegExp, string][] = [[/₺|\btl\b/i, "TRY"], [/€/, "EUR"], [/£/, "GBP"], [/¥|円/, "JPY"], [/₽/, "RUB"], [/₩/, "KRW"], [/₹/, "INR"], [/₼/, "AZN"], [/\$/, "USD"]];
export const codeOfCurrency = (v: unknown): string | undefined => {
  const s = String(v ?? "").trim();
  if (/^[a-z]{3}$/i.test(s)) return s.toUpperCase();
  return SIGNS.find(([sign]) => sign.test(s))?.[1];
};

/** Reads "1.250,50 TL", "$12.99" and plain numbers. */
export function parseMoney(v: unknown): { price: number; currency?: string } | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? { price: v } : null;
  if (typeof v !== "string") return null;
  const m = v.trim().match(/^([^\d.,-]*?)\s*(\d[\d.,\s\u00a0']*)\s*([^\d.,]*)$/);
  if (!m) return null;
  const currency = codeOfCurrency(m[1]) ?? codeOfCurrency(m[3]);
  if ((m[1] || m[3]) && !currency) return null;
  const digits = m[2].replace(/[\s\u00a0']/g, "").replace(/[.,]$/, "");
  const signs = digits.replace(/\d/g, "");
  const last = signs.at(-1) ?? "";
  // The last sign counts cents, unless it only splits thousands.
  const cents = !!last && !(signs.length > 1 && new Set(signs).size === 1) && (new Set(signs).size > 1 || !/^[1-9]\d{0,2}[.,]\d{3}$/.test(digits));
  const at = cents ? digits.lastIndexOf(last) : digits.length;
  const price = Number(`${digits.slice(0, at).replace(/\D/g, "")}.${digits.slice(at + 1) || 0}`);
  return Number.isFinite(price) ? { price: Math.round(price * 100) / 100, ...(currency ? { currency } : {}) } : null;
}

export function money(price: number, currency: string | undefined, language: string): string {
  try {
    if (currency) return new Intl.NumberFormat(language, { style: "currency", currency, currencyDisplay: "narrowSymbol", minimumFractionDigits: Number.isInteger(price) ? 0 : undefined }).format(price);
  } catch {
    // Not a currency that this device knows.
  }
  return `${price}${currency ? ` ${currency}` : ""}`;
}

/** For an axis: "₺500", "₺20K". */
export function moneyShort(price: number, currency: string | undefined, language: string): string {
  if (Math.abs(price) < 10_000) return money(price, currency, language);
  const short = { notation: "compact", minimumFractionDigits: 0, maximumFractionDigits: 1 } as const;
  try {
    if (currency) return new Intl.NumberFormat(language, { ...short, style: "currency", currency, currencyDisplay: "narrowSymbol" }).format(price);
  } catch {
    // Not a currency that this device knows.
  }
  return `${new Intl.NumberFormat(language, short).format(price)}${currency ? ` ${currency}` : ""}`;
}

/** As it is typed into a field. */
export const typedPrice = (n: number, language: string): string => new Intl.NumberFormat(language, { useGrouping: false, minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }).format(n);

export function day(iso: string, language: string): string {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(language, { day: "numeric", month: "short", year: "numeric" });
}

// How many there are

/** Weights and lengths have a few digits behind the point. More of them would only come from how computers add. */
export const tidy = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * Reads how many there are: "12", "1,5" or "0.350". What splits thousands and what comes before the grams depends on the
 * language, so "1.500" is a thousand and a half in Turkish, and one and a half in English.
 */
export function parseCount(v: unknown, language: string): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? tidy(v) : null;
  let s = String(v ?? "").replace(/[\s\u00a0']/g, "");
  const thousands = new Intl.NumberFormat(language).formatToParts(12345).find((p) => p.type === "group")?.value === "." ? "." : ",";
  if (new RegExp(`^-?[1-9]\\d{0,2}(\\${thousands}\\d{3})+(?!\\d)`).test(s)) s = s.split(thousands).join("");
  s = s.replace(",", ".");
  return /^-?(\d+\.?\d*|\.\d+)$/.test(s) ? tidy(Number(s)) : null;
}

export const typedCount = (n: number, language: string): string => new Intl.NumberFormat(language, { useGrouping: false, maximumFractionDigits: 3 }).format(n);

/** With its unit, if it has one: "12", "1.5 kg". */
export const showCount = (n: number, unit: string | undefined, language: string): string => `${new Intl.NumberFormat(language, { maximumFractionDigits: 3 }).format(n)}${unit ? ` ${unit}` : ""}`;

/** Usually one more is meant, but not of something that is sold by weight or length. */
export const isMeasured = (unit: string | undefined): boolean => /^(kg|kilo|kilogram|gr?|gram|lt?|litre|liter|ml|cl|mt?|metre|meter|cm|m2|m²|m3|m³)$/i.test(unit?.trim() ?? "");
