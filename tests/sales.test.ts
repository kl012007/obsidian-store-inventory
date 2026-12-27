import { describe, expect, it } from "vitest";
import { moneyShort } from "../src/money";
import { Order, reportOf } from "../src/order";
import { bestSellers, salesOver, ticks } from "../src/sales";

const NOW = new Date(2026, 11, 26, 15, 30);
let n = 0;
const order = (date: string, price = 100, more: Partial<Order> = {}): Order => ({
  id: `o${n++}`, at: Date.parse(date), date, included: true, currency: "EUR", lines: [{ item: "a", title: "Tea", quantity: 1, price }], payments: { cash: price }, ...more,
});
const filled = (orders: Order[], period: Parameters<typeof salesOver>[1]) => {
  const { step, slots } = salesOver(orders, period, NOW);
  return { step, first: slots[0].key, last: slots.at(-1)?.key, n: slots.length, sold: Object.fromEntries(slots.filter((s) => s.orders).map((s) => [s.key, s.total])) };
};

describe("sales over time", () => {
  it("are by hour today, also before opening and after closing", () => {
    expect(filled([order("2026-12-26T09:59"), order("2026-12-26T09:00", 50)], "today")).toEqual({ step: "hour", first: "08", last: "20", n: 13, sold: { "09": 150 } });
    expect(filled([order("2026-12-26T00:10"), order("2026-12-26T23:59")], "today")).toMatchObject({ first: "00", last: "23", n: 24 });
  });
  it("are by day for a week and a month, with the days without any", () => {
    expect(filled([order("2026-12-20T10:00"), order("2026-12-26T10:00")], "week")).toEqual({ step: "day", first: "2026-12-20", last: "2026-12-26", n: 7, sold: { "2026-12-20": 100, "2026-12-26": 100 } });
    expect(filled([order("2026-12-01T10:00")], "month")).toMatchObject({ first: "2026-12-01", last: "2026-12-31", n: 31 });
  });
  it("get longer steps the longer the store is there", () => {
    expect(filled([order("2026-12-26T10:00")], "all")).toMatchObject({ step: "day", n: 7 });
    expect(filled([order("2026-11-26T10:00")], "all")).toMatchObject({ step: "day", first: "2026-11-26", n: 31 });
    expect(filled([order("2026-11-25T10:00")], "all")).toMatchObject({ step: "month", first: "2026-11", last: "2026-12", n: 2 });
    expect(filled([order("2025-01-31T10:00")], "all")).toMatchObject({ step: "month", first: "2025-01", n: 24 });
    expect(filled([order("2024-12-31T10:00")], "all")).toMatchObject({ step: "year", first: "2024", last: "2026", n: 3 });
  });
  it("lose nothing to a clock that is wrong", () => {
    const orders = [order("0001-01-01T10:00"), order("9999-12-31T10:00"), order("2026-12-26T10:00")];
    expect(filled(orders, "all")).toEqual({ step: "year", first: "2006", last: "2026", n: 21, sold: { "2006": 100, "2026": 200 } });
    expect(filled([order("2026-12-28T10:00")], "week").sold).toEqual({ "2026-12-26": 100 });
  });
  it("add up to the same as the report, without what was cancelled", () => {
    const vat = { included: false, lines: [{ item: "a", title: "Tea", quantity: 3, price: 9.99, vat: 20, buy: 4 }] };
    const orders = [order("2026-12-26T10:00", 0, vat), order("2026-12-25T10:00", 80), order("2026-12-24T10:00", 500, { cancelled: true })];
    const { slots } = salesOver(orders, "week", NOW);
    const [report] = reportOf(orders);
    expect(slots.reduce((a, s) => a + s.total, 0)).toBeCloseTo(report.total);
    expect(slots.map((s) => s.profit)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, report.profit]);
    expect(bestSellers(orders).reduce((a, s) => a + s.total, 0)).toBeCloseTo(report.total);
  });
});

describe("best sellers", () => {
  it("are what brought in the most, by their last name", () => {
    const line = (item: string, title: string, quantity: number, price: number, unit?: string) => ({ item, title, quantity, price, ...(unit ? { unit } : {}) });
    const orders = [
      order("2026-12-26T10:00", 0, { lines: [line("a", "Black tea", 1, 10), line("b", "Cheese", 0.35, 100, "kg")] }),
      order("2026-12-25T10:00", 0, { lines: [line("a", "Tea", 2, 10), line("b", "Cheese", 0.1, 100, "kg")] }),
    ];
    expect(bestSellers(orders)).toEqual([{ item: "b", title: "Cheese", unit: "kg", quantity: 0.45, total: 45 }, { item: "a", title: "Black tea", unit: undefined, quantity: 3, total: 30 }]);
  });
});

describe("an axis", () => {
  it("has round numbers around everything, also a loss", () => {
    expect(ticks(0, 95)).toEqual([0, 50, 100]);
    expect(ticks(-12, 40)).toEqual([-20, 0, 20, 40]);
    expect(ticks(0, 0.3)).toEqual([0, 0.1, 0.2, 0.3]);
  });
  it("shortens large amounts", () => {
    expect([moneyShort(500, "EUR", "en"), moneyShort(20_000, "EUR", "en"), moneyShort(12_500, undefined, "en"), moneyShort(-15_000, "TRY", "en")]).toEqual(["€500", "€20K", "12.5K", "-₺15K"]);
  });
});
