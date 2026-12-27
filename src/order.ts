import type { Props } from "./sync-core";
import { tidy } from "./money";
import { t } from "./words";

/** The `type` of a note about a sale. */
export const ORDER = "store-order";

export const METHODS = ["cash", "card", "transfer", "other"] as const;
export type Method = (typeof METHODS)[number];
export const METHOD: Record<Method, string> = { cash: "Cash", card: "Card", transfer: "Bank transfer", other: "Other" };

/** One item in an order. What it is called and costs is kept, in case that changes later. */
export interface Line {
  /** The id of what was sold, as in `idOf`. */
  item: string;
  title: string;
  /** What the customer kept. */
  quantity: number;
  /** How many more there were, that came back. */
  returned?: number;
  /** What it is counted in, unless that is pieces. */
  unit?: string;
  /** For one. */
  price: number;
  /** What one was bought for, if that was known. */
  buy?: number;
  /** In percent, as it was when it was sold. Without one nobody had said what it is, which isn't the same as 0. */
  vat?: number;
}

/** What was given back for something that was returned. */
export interface Refund {
  /** YYYY-MM-DDTHH:mm */
  date: string;
  method: Method;
  /** 0 if it hadn't been paid yet. */
  amount: number;
}

export interface Order {
  id: string;
  /** Milliseconds, and the same as the seller's clock showed it: YYYY-MM-DDTHH:mm */
  at: number;
  date: string;
  lines: Line[];
  /** What each part of the payment was, without the change that was given back. What was refunded is still in it. */
  payments: Partial<Record<Method, number>>;
  /** One for each time that something was returned. */
  refunds?: Refund[];
  /** Given back in cash. */
  change?: number;
  currency?: string;
  /** Whether prices have the VAT in them. Otherwise it comes on top. */
  included: boolean;
  /** The store uses VAT, so a line without a rate is missing one. */
  taxed?: boolean;
  /** What was in it is back in stock. */
  cancelled?: boolean;
  customer?: string;
  /** The device that it was made on. */
  seller?: string;
}

export const cents = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const sum = (all: number[]): number => cents(all.reduce((a, b) => a + b, 0));

/** What was sold at one rate. */
export interface RateSum {
  /** Undefined for what should have had one. */
  rate?: number;
  net: number;
  vat: number;
  total: number;
}

export interface Sums {
  /** Before VAT. */
  net: number;
  vat: number;
  /** For each rate, the lowest first. Empty if there is no VAT at all. */
  rates: RateSum[];
  /** What the customer pays. */
  total: number;
  /** How many things. Something that is weighed counts as one. */
  count: number;
  /** Without what was refunded. */
  paid: number;
  refunded: number;
  /** Still to be paid. Never below zero. */
  due: number;
  /** What is left after VAT and what they were bought for. Undefined if that isn't known for all of them. */
  profit?: number;
}

/** What is left of a payment after refunds. Below zero if something paid by card was refunded in cash. */
export const keptOf = ({ payments, refunds = [] }: Pick<Order, "payments" | "refunds">, m: Method): number => cents((payments[m] ?? 0) - sum(refunds.filter((r) => r.method === m).map((r) => r.amount)));

/** What to show of an order: what the customer kept, or everything that was in it if all of it came back. */
export const shownIn = (o: Order): Line[] => {
  const kept = o.lines.filter((l) => l.quantity);
  return kept.length ? kept : o.lines.map((l) => ({ ...l, quantity: l.returned ?? 0 }));
};

/** VAT is worked out for each rate as a whole, as on a bill, and not for each line. */
export function sumsOf({ lines: all, included, payments, refunds, taxed }: Pick<Order, "lines" | "included" | "payments" | "refunds" | "taxed">): Sums {
  const lines = all.filter((l) => l.quantity);
  const listedAt = new Map<number | undefined, number>();
  for (const l of lines) listedAt.set(l.vat, (listedAt.get(l.vat) ?? 0) + cents(l.price * l.quantity));
  const rates = [...listedAt].map(([rate, n]): RateSum => {
    const amount = cents(n);
    const vat = cents(included ? (amount * (rate ?? 0)) / (100 + (rate ?? 0)) : (amount * (rate ?? 0)) / 100);
    return { rate, net: cents(included ? amount - vat : amount), vat, total: cents(included ? amount : amount + vat) };
  }).sort((a, b) => (a.rate ?? 101) - (b.rate ?? 101));
  const [net, vat, total] = [sum(rates.map((r) => r.net)), sum(rates.map((r) => r.vat)), sum(rates.map((r) => r.total))];
  const refunded = sum((refunds ?? []).map((r) => r.amount));
  const paid = cents(sum(METHODS.map((m) => payments[m] ?? 0)) - refunded);
  const known = lines.every((l) => l.buy !== undefined);
  return {
    net, vat, total, paid, refunded,
    rates: taxed || lines.some((l) => l.vat !== undefined) ? rates : [],
    count: lines.reduce((n, l) => n + (Number.isInteger(l.quantity) ? l.quantity : 1), 0),
    due: Math.max(0, cents(total - paid)),
    ...(known ? { profit: cents(net - sum(lines.map((l) => (l.buy ?? 0) * l.quantity))) } : {}),
  };
}

/**
 * Takes what was typed for each part of a payment. More cash than needed means that some was given back.
 * Throws if the other parts alone are more than the total.
 */
export function settle(total: number, given: Partial<Record<Method, number>>): Pick<Order, "payments" | "change"> {
  const payments: Order["payments"] = {};
  for (const m of METHODS) if (given[m]) payments[m] = cents(given[m] as number);
  const over = cents(sum(METHODS.map((m) => payments[m] ?? 0)) - total);
  if (over <= 0) return { payments };
  if (over > (payments.cash ?? 0)) throw new Error(t("That is more than the total. Only cash can be given back."));
  payments.cash = cents((payments.cash ?? 0) - over);
  if (!payments.cash) delete payments.cash;
  return { payments, change: over };
}

/** How many of each line come back, in the order of the lines. */
function without(o: Order, back: number[]): Line[] {
  return o.lines.map((l, i) => {
    const n = tidy(Math.min(l.quantity, Math.max(0, back[i] || 0)));
    return n ? { ...l, quantity: tidy(l.quantity - n), returned: tidy((l.returned ?? 0) + n) } : l;
  });
}
/** What the customer gets back. Less than the price if it wasn't fully paid. */
export const refundFor = (o: Order, back: number[]): number => Math.max(0, cents(sumsOf(o).paid - sumsOf({ ...o, lines: without(o, back) }).total));

/** Takes things back into stock, and gives the money for them back. */
export function takeBack(o: Order, back: number[], method: Method, date: string): Order {
  return { ...o, lines: without(o, back), refunds: [...(o.refunds ?? []), { date, method, amount: refundFor(o, back) }] };
}
/** As if nothing had been returned. */
export function undoReturns({ refunds: _, ...o }: Order): Order {
  return { ...o, lines: o.lines.map(({ returned = 0, ...l }) => ({ ...l, quantity: tidy(l.quantity + returned) })) };
}

export const STATES = ["paid", "unpaid", "returned", "cancelled"] as const;
export type OrderState = (typeof STATES)[number];
export const stateOf = (o: Order): OrderState => (o.cancelled ? "cancelled" : o.lines.length && o.lines.every((l) => !l.quantity) ? "returned" : sumsOf(o).due > 0 ? "unpaid" : "paid");

/** Short enough to say aloud. Made from the date and the id, so that devices never have to agree on the next number. */
export const numberOf = (o: Pick<Order, "id" | "date">): string => `${o.date.slice(2, 10).replace(/-/g, "")}-${o.id.replace(/-/g, "").slice(0, 4).toUpperCase()}`;

const two = (n: number): string => String(n).padStart(2, "0");
export const clock = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;

/** Everything that is counted stands in `data`, as one value, since syncing decides about each property by itself. The rest is there to read, and for Bases. */
const SHOWN = ["title", "date", "status", "customer", "items", "count", "total", "vat", "profit", "paid", "refunded", "due", ...METHODS, "change", "currency", "seller", "data"] as const;

export function orderProps(o: Order, before: Props = {}): Props {
  const s = sumsOf(o);
  const shown: Partial<Record<(typeof SHOWN)[number], unknown>> = {
    // Made once, in the language of whoever took it. Devices in two languages would argue about it.
    title: typeof before.title === "string" && before.title ? before.title : t`Order ${numberOf(o)}`, date: o.date, status: stateOf(o), customer: o.customer,
    items: shownIn(o).map((l) => `${l.quantity}${l.unit ? ` ${l.unit}` : ""} × ${l.title}`), count: s.count, total: s.total, vat: s.vat || undefined, profit: s.profit, paid: s.paid, refunded: s.refunded || undefined, due: s.due || undefined,
    ...Object.fromEntries(METHODS.map((m) => [m, keptOf(o, m) || undefined])), change: o.change, currency: o.currency, seller: o.seller, data: JSON.stringify(o),
  };
  const out: Props = { ...before, type: ORDER, orderId: o.id };
  for (const k of SHOWN) {
    if (shown[k] === undefined) delete out[k];
    else out[k] = shown[k];
  }
  return out;
}

const amount = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) && x >= 0 && x < 1e12 ? x : undefined);
const text = (x: unknown, most = 300): string | undefined => (typeof x === "string" && x.trim() ? x.trim().slice(0, most) : undefined);

/** From a note, which may come from another device or have been changed by hand. */
export function readOrder(props: Props | undefined | null): Order | null {
  if (props?.type !== ORDER || typeof props.data !== "string") return null;
  let o: Partial<Order> | null;
  try {
    o = JSON.parse(props.data) as Partial<Order> | null;
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || !Array.isArray(o.lines) || !Number.isFinite(o.at) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(String(o.date))) return null;
  const lines = o.lines.flatMap((l: Partial<Line> | null): Line[] => {
    const [item, price, quantity = 0, returned = 0] = [text(l?.item), amount(l?.price), amount(l?.quantity), amount(l?.returned)];
    if (!item || price === undefined || !(quantity || returned)) return [];
    const [buy, vat, unit] = [amount(l?.buy), amount(l?.vat), text(l?.unit, 20)];
    return [{ item, title: text(l?.title) ?? item, quantity: tidy(quantity), ...(returned ? { returned: tidy(returned) } : {}), ...(unit ? { unit } : {}), price, ...(buy !== undefined ? { buy } : {}), ...(vat !== undefined && vat <= 100 ? { vat } : {}) }];
  });
  const payments: Order["payments"] = {};
  for (const m of METHODS) if (amount(o.payments?.[m])) payments[m] = o.payments?.[m];
  const refunds = (Array.isArray(o.refunds) ? o.refunds : []).flatMap((r: Partial<Refund> | null): Refund[] => {
    const [date, method, n] = [String(r?.date), METHODS.find((m) => m === r?.method), amount(r?.amount)];
    return /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(date) && method && n !== undefined ? [{ date, method, amount: n }] : [];
  });
  const [currency, customer, seller] = [text(o.currency, 3), text(o.customer), text(o.seller, 100)];
  return {
    id: String(props.orderId ?? o.id), at: o.at as number, date: String(o.date), lines, payments, ...(refunds.length ? { refunds } : {}), included: o.included !== false, ...(o.taxed === true ? { taxed: true } : {}),
    ...(amount(o.change) ? { change: o.change } : {}), ...(currency ? { currency } : {}), ...(o.cancelled === true ? { cancelled: true } : {}),
    ...(customer ? { customer } : {}), ...(seller ? { seller } : {}),
  };
}

/** How many of each thing were sold, and didn't come back. */
export function soldIn(orders: Order[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const o of orders) if (!o.cancelled) for (const l of o.lines) if (l.quantity) out.set(l.item, tidy((out.get(l.item) ?? 0) + l.quantity));
  return out;
}

export interface Report extends Record<Method, number> {
  currency: string;
  rates: RateSum[];
  orders: number;
  count: number;
  total: number;
  vat: number;
  refunded: number;
  due: number;
  /** Only of the orders where it is known, and how many those aren't. */
  profit: number;
  unknown: number;
}

/** Added up for each currency, the one with the most orders first. Cancelled orders don't count. */
export function reportOf(orders: Order[]): Report[] {
  const all = new Map<string, Report>();
  for (const o of orders) {
    if (o.cancelled) continue;
    const currency = o.currency ?? "";
    const r = all.get(currency) ?? { currency, rates: [], orders: 0, count: 0, total: 0, vat: 0, refunded: 0, due: 0, profit: 0, unknown: 0, cash: 0, card: 0, transfer: 0, other: 0 };
    all.set(currency, r);
    const s = sumsOf(o);
    // If everything came back nothing was sold, but the money may have gone out another way than it came in.
    if (stateOf(o) !== "returned") r.orders++;
    for (const one of s.rates) {
      const same = r.rates.find((x) => x.rate === one.rate);
      if (same) for (const k of ["net", "vat", "total"] as const) same[k] = cents(same[k] + one[k]);
      else r.rates.push({ ...one });
    }
    r.rates.sort((a, b) => (a.rate ?? 101) - (b.rate ?? 101));
    for (const k of ["count", "total", "vat", "refunded", "due"] as const) r[k] = cents(r[k] + s[k]);
    for (const m of METHODS) r[m] = cents(r[m] + keptOf(o, m));
    if (s.profit === undefined) r.unknown++;
    else r.profit = cents(r.profit + s.profit);
  }
  return [...all.values()].sort((a, b) => b.orders - a.orders);
}

export const PERIODS = { today: "Today", week: "7 days", month: "This month", all: "All" } as const;
export type Period = keyof typeof PERIODS;
/** By the date that the seller saw. */
export function inPeriod(date: string, period: Period, now = new Date()): boolean {
  if (period === "all") return true;
  const today = clock(now);
  if (period === "today") return date.slice(0, 10) === today.slice(0, 10);
  if (period === "month") return date.slice(0, 7) === today.slice(0, 7);
  return date.slice(0, 10) > clock(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7)).slice(0, 10);
}

/** A percentage, or undefined if it isn't one. A sign before or after it is fine. */
export function parseRate(v: unknown): number | undefined {
  const s = String(v ?? "").replace(/[%\s]/g, "").replace(",", ".");
  const n = s ? Number(s) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : undefined;
}
