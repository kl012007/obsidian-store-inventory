import { parseRate, type Sums } from "./order";
import { locale, t } from "./words";

/** VAT differs between kinds of goods, so a category can have its own rate. Only what the user typed counts, and no rate isn't 0%. */
export interface CategoryRate {
  category: string;
  /** In percent. */
  vat: number;
}
export interface Rate {
  /** Undefined if nobody said what it is. */
  vat?: number;
  from?: "item" | "category" | "store";
}

/** The same for "İçecek", "içecek " and "IÇECEK". */
export const categoryKey = (name: string): string => name.normalize("NFC").trim().replace(/\s+/g, " ").replace(/[Iİı]/g, "i").toLowerCase().replace(/i\u0307/g, "i");

/** From storage or another device, so checked. Undefined if there is no list at all, as in older data. */
export function readRates(x: unknown): CategoryRate[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const out = new Map<string, CategoryRate>();
  for (const r of x.slice(0, 1000) as (Partial<CategoryRate> | null)[]) {
    const vat = parseRate(r?.vat);
    if (typeof r?.category !== "string" || !r.category.trim() || vat === undefined) continue;
    out.set(categoryKey(r.category), { category: r.category.replace(/\s+/g, " ").trim().slice(0, 200), vat });
  }
  return [...out.values()];
}

/** An item's own rate comes first, then its category's, then the general one of the store. */
export function rateFor(terms: { vat?: number; rates?: CategoryRate[] }, category: string | undefined, own?: number): Rate {
  if (own !== undefined) return { vat: own, from: "item" };
  const its = category ? terms.rates?.find((r) => categoryKey(r.category) === categoryKey(category)) : undefined;
  if (its) return { vat: its.vat, from: "category" };
  return terms.vat !== undefined ? { vat: terms.vat, from: "store" } : {};
}

export const percent = (rate: number): string => new Intl.NumberFormat(locale(), { style: "percent", maximumFractionDigits: 2 }).format(rate / 100);

/** "10% (from Drinks)" */
export function rateText({ vat, from }: Rate, category: string | undefined): string {
  if (vat === undefined) return t("No VAT rate");
  return from === "item" ? t`${percent(vat)} (only this item)` : from === "category" ? t`${percent(vat)} (from ${category ?? ""})` : t`${percent(vat)} (from the store)`;
}

export interface SumRow {
  text: string;
  amount: number;
  kind?: "total" | "rate" | "wrong";
}
/** The lines under an order: what it comes to, and the VAT for each rate in it. */
export function sumRows(s: Sums, included: boolean): SumRow[] {
  const known = s.rates.flatMap((r) => (r.rate === undefined ? [] : [{ text: percent(r.rate), amount: r.vat }]));
  const missing = s.rates.find((r) => r.rate === undefined);
  const name = included ? t("VAT in it") : t("VAT");
  const vat: SumRow[] = known.length === 1 ? [{ text: `${name} (${known[0].text})`, amount: s.vat }] : known.length ? [{ text: name, amount: s.vat }, ...known.map((r): SumRow => ({ ...r, kind: "rate" }))] : [];
  if (missing) vat.push({ text: t("Sold with no VAT rate"), amount: missing.total, kind: "wrong" });
  const total: SumRow = { text: t("Total"), amount: s.total, kind: "total" };
  return included ? [total, ...vat] : [...(known.length ? [{ text: t("Before VAT"), amount: s.net }] : []), ...vat, total];
}
