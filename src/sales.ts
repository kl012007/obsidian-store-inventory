import { tidy } from "./money";
import { cents, clock, Order, Period, stateOf, sumsOf } from "./order";

/** What a column of the chart stands for. */
export type Step = "hour" | "day" | "month" | "year";

/** What was sold in an hour, on a day, and so on. */
export interface Slot {
  /** "14", "2026-12-26", "2026-12" or "2026" */
  key: string;
  orders: number;
  total: number;
  /** Only of the orders where it is known. Undefined if it isn't known for any. */
  profit?: number;
}

export interface Sales {
  step: Step;
  slots: Slot[];
  /** The one that is going on now. */
  now: string;
}

const PART: Record<Step, [number, number]> = { hour: [11, 13], day: [0, 10], month: [0, 7], year: [0, 4] };
const keyOf = (date: string, step: Step): string => date.slice(...PART[step]);
const MOST_YEARS = 20;

/** From the first to the last, also the ones where nothing was sold. */
function keysBetween(first: Date, last: Date, step: Exclude<Step, "hour">): string[] {
  const out: string[] = [];
  const [y, m, d] = [first.getFullYear(), first.getMonth(), first.getDate()];
  const end = keyOf(clock(last), step);
  for (let i = 0; ; i++) {
    const key = keyOf(clock(step === "day" ? new Date(y, m, d + i, 12) : step === "month" ? new Date(y, m + i, 1, 12) : new Date(y + i, 0, 1, 12)), step);
    if (key > end) return out;
    out.push(key);
  }
}

/** What was sold over time, by the clock of whoever sold it. Cancelled orders don't count, and neither does what came back. */
export function salesOver(orders: Order[], period: Period, now = new Date()): Sales {
  const real = orders.filter((o) => !["cancelled", "returned"].includes(stateOf(o)));
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  let step: Step = "day";
  let keys: string[];
  if (period === "today") {
    step = "hour";
    const hours = real.map((o) => Number(keyOf(o.date, step)));
    const [from, to] = [Math.min(8, ...hours), Math.max(20, ...hours)];
    keys = Array.from({ length: to - from + 1 }, (_, i) => String(from + i).padStart(2, "0"));
  } else if (period === "month") keys = keysBetween(new Date(y, m, 1), new Date(y, m + 1, 0), step);
  else {
    const week = new Date(y, m, d - 6);
    const oldest = real.reduce((a, o) => (o.date < a ? o.date : a), clock(week));
    const first = period === "week" ? week : new Date(`${oldest.slice(0, 10)}T12:00:00`);
    if (first < new Date(y, m, d - 30)) step = first < new Date(y - 2, m + 1, 1) ? "year" : "month";
    keys = keysBetween(step === "year" ? new Date(Math.max(first.getFullYear(), y - MOST_YEARS), 0, 1) : first, now, step);
  }
  const slots = new Map(keys.map((key): [string, Slot] => [key, { key, orders: 0, total: 0 }]));
  for (const o of real) {
    const key = keyOf(o.date, step);
    // A clock that is wrong shouldn't make the chart endless, or lose a sale.
    const slot = slots.get(key) ?? (slots.get(key < keys[0] ? keys[0] : keys[keys.length - 1]) as Slot);
    const { total, profit } = sumsOf(o);
    slot.orders++;
    slot.total = cents(slot.total + total);
    if (profit !== undefined) slot.profit = cents((slot.profit ?? 0) + profit);
  }
  return { step, slots: [...slots.values()], now: keyOf(clock(now), step) };
}

export interface Seller {
  /** As in a `Line`. */
  item: string;
  title: string;
  unit?: string;
  quantity: number;
  /** With VAT, as the customer paid it. */
  total: number;
}

/** What brought in the most first. The newest order comes first in `orders`, so an item goes by its last name. */
export function bestSellers(orders: Order[]): Seller[] {
  const all = new Map<string, Seller>();
  for (const o of orders) {
    if (o.cancelled) continue;
    for (const l of o.lines) {
      if (!l.quantity) continue;
      const one = all.get(l.item) ?? { item: l.item, title: l.title, unit: l.unit, quantity: 0, total: 0 };
      all.set(l.item, one);
      one.quantity = tidy(one.quantity + l.quantity);
      one.total = cents(one.total + l.price * l.quantity * (o.included ? 1 : 1 + (l.vat ?? 0) / 100));
    }
  }
  return [...all.values()].sort((a, b) => b.total - a.total);
}

/** Round numbers for an axis, such as 0, 20, 40. */
export function ticks(low: number, high: number, about = 3): number[] {
  const rough = (high - low || 1) / about;
  const unit = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * unit).find((s) => s >= rough) ?? rough;
  const [first, last] = [Math.floor(low / step), Math.ceil(high / step)];
  return Array.from({ length: last - first + 1 }, (_, i) => cents((first + i) * step));
}
