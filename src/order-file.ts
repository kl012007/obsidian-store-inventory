import { fold } from "./codes";
import type { Cell } from "./files/table";
import { writeXlsx } from "./files/xlsx";
import { cents, keptOf, METHOD, METHODS, numberOf, Order, reportOf, stateOf, sumsOf } from "./order";
import { percent } from "./vat";
import { t } from "./words";

/** Whether an order has all of these words somewhere. */
export const orderHas = (o: Order, query: string): boolean => {
  const all = fold([numberOf(o), o.customer, o.seller, ...o.lines.map((l) => l.title)].filter(Boolean).join(" "));
  return fold(query).split(" ").every((w) => all.includes(w));
};

/** A workbook with the orders, and with everything that was in them. */
export function ordersFile(orders: Order[]): Uint8Array {
  const reports = reportOf(orders);
  // A column for each rate, if there are several.
  const all = [...new Set(orders.flatMap((o) => sumsOf(o).rates.map((r) => r.rate)))].sort((a, b) => (a ?? 101) - (b ?? 101));
  const rates = all.length > 1 ? all : [];
  return writeXlsx([
    {
      name: t("Orders"),
      columns: [t("Order"), t("Date"), t("Time"), t("Status"), t("Customer"), t("Items"), t("Total"), t("VAT"), ...rates.map((r) => (r === undefined ? t("Sold with no VAT rate") : `${t("VAT")} ${percent(r)}`)), ...METHODS.map((m) => t(METHOD[m])), t("Given back"), t("Refunded"), t("Not paid"), t("Profit"), t("Currency"), t("Sold on")],
      rows: orders.map((o): Cell[] => {
        const s = sumsOf(o);
        return [numberOf(o), o.date.slice(0, 10), o.date.slice(11), t(stateOf(o)), o.customer ?? null, s.count, s.total, s.vat, ...rates.map((rate) => { const r = s.rates.find((x) => x.rate === rate); return (rate === undefined ? r?.total : r?.vat) ?? 0; }), ...METHODS.map((m) => keptOf(o, m)), o.change ?? 0, s.refunded, s.due, s.profit ?? null, o.currency ?? null, o.seller ?? null];
      }),
    },
    {
      name: t("Items"),
      columns: [t("Order"), t("Date"), t("Status"), t("Name"), t("Barcode or ID"), t("Quantity"), t("Returned"), t("Unit"), t("Price"), t("Sum"), t("VAT %"), t("Buy price"), t("Currency")],
      rows: orders.flatMap((o) => o.lines.map((l): Cell[] => [numberOf(o), o.date.slice(0, 10), t(stateOf(o)), l.title, l.item, l.quantity, l.returned ?? 0, l.unit ?? null, l.price, cents(l.price * l.quantity), l.vat ?? null, l.buy ?? null, o.currency ?? null])),
    },
    ...(all.length ? [{
      name: t("VAT"),
      columns: [t("VAT %"), t("Before VAT"), t("VAT"), t("Total"), t("Currency")],
      rows: reports.flatMap((r) => r.rates.map((x): Cell[] => [x.rate ?? t("No VAT rate"), x.net, x.vat, x.total, r.currency || null])),
    }] : []),
  ]);
}
