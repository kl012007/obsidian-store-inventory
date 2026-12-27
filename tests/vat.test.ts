import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Line, type Order, orderProps, readOrder, reportOf, sumsOf } from "../src/order";
import { ordersFile } from "../src/order-file";
import { readSettings } from "../src/settings-data";
import { changeTerms, followTerms, newStore, readTerms } from "../src/stores";
import { rateFor, rateText, readRates, sumRows } from "../src/vat";
import { speak } from "../src/words";
import { Device, Link, wait } from "./device";

const rates = [{ category: "İçecek", vat: 10 }, { category: "Kahvaltılık", vat: 1 }, { category: "Vergisiz", vat: 0 }];
const line = (item: string, price: number, vat?: number, quantity = 1): Line => ({ item, title: item.toUpperCase(), quantity, price, ...(vat !== undefined ? { vat } : {}) });
const order = (lines: Line[], more: Partial<Order> = {}): Order => ({ id: "0f8fad5b-d9cb-469f-a165-70867728950e", at: 1_790_000_000_000, date: "2026-12-26T14:05", included: true, currency: "TRY", lines, payments: {}, ...more });
afterEach(() => speak(""));

describe("the rate of an item", () => {
  it("is its own, then its category's, then the store's", () => {
    const terms = { vat: 8, rates };
    expect(rateFor(terms, "İçecek", 5)).toEqual({ vat: 5, from: "item" });
    expect(rateFor(terms, "İçecek")).toEqual({ vat: 10, from: "category" });
    expect(rateFor(terms, "Temizlik")).toEqual({ vat: 8, from: "store" });
    expect(rateFor(terms, undefined)).toEqual({ vat: 8, from: "store" });
    expect(rateFor({ rates }, "Temizlik")).toEqual({});
  });
  it("can be 0, which isn't the same as none", () => {
    expect(rateFor({ vat: 8, rates }, "İçecek", 0)).toEqual({ vat: 0, from: "item" });
    expect(rateFor({ vat: 8, rates }, "Vergisiz")).toEqual({ vat: 0, from: "category" });
    expect(rateFor({ vat: 0 }, "x")).toEqual({ vat: 0, from: "store" });
    expect(readTerms({ vat: 0 })).toEqual({ vat: 0 });
    expect([rateText({ vat: 0, from: "item" }, ""), rateText({}, "x")]).toEqual(["0% (only this item)", "No VAT rate"]);
  });
  it("finds the category with other capitals and spaces, in both languages", () => {
    for (const same of ["içecek", " İÇECEK ", "IÇECEK", "i\u0307çecek"]) expect(rateFor({ rates }, same).vat, same).toBe(10);
    for (const same of ["KAHVALTILIK", "kahvaltılık", "Kahvaltilik"]) expect(rateFor({ rates }, same).vat, same).toBe(1);
    expect(rateFor({ rates: [{ category: "Drinks", vat: 7 }] }, "DRINKS").vat).toBe(7);
    expect(rateFor({ rates }, "İçecekler").vat).toBeUndefined();
  });
  it("says where it comes from, in Turkish too", () => {
    speak("tr");
    expect(rateText({ vat: 10, from: "category" }, "Kahvaltılık")).toBe("%10 (Kahvaltılık kategorisinden)");
    expect(rateText({}, "x")).toBe("KDV oranı yok");
  });
  it("is never guessed", () => {
    for (const language of ["en", "tr"]) {
      const s = readSettings({ language }).stores[0];
      expect(s).not.toHaveProperty("vat");
      expect(s).not.toHaveProperty("rates");
    }
    expect(newStore([], "Shop")).not.toHaveProperty("vat");
  });
  it("is checked when it is read", () => {
    expect(readRates([{ category: " Süt  ürünleri ", vat: "1" }, { category: "süt ürünleri", vat: 2 }, { category: "", vat: 1 }, { category: "x", vat: 900 }, null, 4])).toEqual([{ category: "süt ürünleri", vat: 2 }]);
    expect(readRates("x")).toBeUndefined();
  });
});

describe("an order with several rates", () => {
  const lines = [line("a", 101, 1), line("b", 55, 10, 2), line("c", 40, 0), line("d", 30)];
  it("has the VAT for each, if prices include it", () => {
    const s = sumsOf(order(lines));
    expect(s.rates).toEqual([{ rate: 0, net: 40, vat: 0, total: 40 }, { rate: 1, net: 100, vat: 1, total: 101 }, { rate: 10, net: 100, vat: 10, total: 110 }, { rate: undefined, net: 30, vat: 0, total: 30 }]);
    expect(s).toMatchObject({ net: 270, vat: 11, total: 281 });
    expect(sumRows(s, true).map((r) => [r.text, r.amount])).toEqual([["Total", 281], ["VAT in it", 11], ["0%", 0], ["1%", 1], ["10%", 10], ["Sold with no VAT rate", 30]]);
  });
  it("has the VAT for each, if it comes on top", () => {
    const s = sumsOf(order(lines, { included: false }));
    expect(s).toMatchObject({ net: 281, vat: 12.01, total: 293.01 });
    expect(sumRows(s, false).map((r) => [r.text, r.amount])).toEqual([["Before VAT", 281], ["VAT", 12.01], ["0%", 0], ["1%", 1.01], ["10%", 11], ["Sold with no VAT rate", 30], ["Total", 293.01]]);
  });
  it("says nothing about VAT where there is none, and does where a rate is missing", () => {
    expect(sumRows(sumsOf(order([line("a", 5)])), true)).toHaveLength(1);
    expect(sumRows(sumsOf(order([line("a", 5)], { taxed: true })), true)[1]).toMatchObject({ text: "Sold with no VAT rate", amount: 5 });
    expect(sumRows(sumsOf(order([line("a", 11, 10)])), true)[1]).toMatchObject({ text: "VAT in it (10%)", amount: 1 });
  });
  it("comes back from its note as it was, also 0 and none", () => {
    const o = order(lines, { taxed: true });
    expect(readOrder(orderProps(o))).toEqual(o);
  });
  it("is added up for each rate, and exported so", () => {
    const [r] = reportOf([order(lines), order([line("b", 11, 10)]), order([line("b", 11, 10)], { cancelled: true })]);
    expect(r.rates.map((x) => [x.rate, x.vat])).toEqual([[0, 0], [1, 1], [10, 11], [undefined, 0]]);
    const files = unzipSync(ordersFile([order(lines)]));
    const [first, , vat] = [1, 2, 3].map((n) => strFromU8(files[`xl/worksheets/sheet${n}.xml`]));
    for (const name of ["VAT 0%", "VAT 1%", "VAT 10%", "Sold with no VAT rate"]) expect(first).toContain(name);
    expect(vat).toContain("No VAT rate");
    expect(vat).toContain("<v>110</v>");
    expect(Object.keys(unzipSync(ordersFile([order([line("a", 5)])])))).not.toContain("xl/worksheets/sheet3.xml");
  });
});

describe("on several devices", () => {
  const base = newStore([], "Shop");
  it("never loses rates to a device that doesn't know them", () => {
    const mine = changeTerms(base, { rates });
    const old = { id: mine.id, name: "Shop", sync: true, currency: "EUR", changed: (mine.changed ?? 0) + 5 };
    expect(followTerms(mine, old)).toMatchObject({ currency: "EUR", rates });
    // And one that was updated gets them, although it changed something else later.
    expect(followTerms({ ...base, currency: "EUR", changed: old.changed }, { id: mine.id, name: "Shop", sync: true, rates, changed: mine.changed })).toMatchObject({ currency: "EUR", rates, changed: old.changed });
    expect(followTerms(mine, { ...old, rates: [] })).toMatchObject({ rates: [] });
    expect(changeTerms(mine, readTerms(mine))).toBe(mine);
  });

  let link: Link, a: Device, b: Device;
  beforeEach(() => {
    vi.useFakeTimers();
    link = new Link();
  });
  afterEach(() => {
    for (const d of [a, b]) {
      d?.syncs.forEach((s) => s.detach());
      d?.stores.forEach((l) => l.stop());
    }
    vi.useRealTimers();
  });
  it("syncs them, and leaves old orders alone", async () => {
    a = new Device(link, 0);
    b = new Device(link, 1);
    await a.use({ currency: "TRY", rates });
    link.set(true);
    await wait();
    expect(b.settings.stores[0].rates).toEqual(rates);
    const { file } = await a.store.add({ title: "Tea", category: "içecek" }, { goods: { stock: 5, sell: 11 } });
    await wait();
    const goods = a.store.goodsOf(a.store.props(file!)!);
    expect(goods.vat).toBe(10);
    const sold = await a.store.saveOrder(order([line("tea", 11, goods.vat)]));
    await wait();
    await a.use({ rates: [{ category: "İçecek", vat: 5 }] });
    await wait();
    expect(b.settings.stores[0].rates).toEqual([{ category: "İçecek", vat: 5 }]);
    expect(a.store.goodsOf(a.store.props(file!)!).vat).toBe(5);
    expect(readOrder(a.store.props(sold))?.lines[0].vat).toBe(10);
    expect(a.store.lostRates).toEqual([]);
    await a.use({ rates: [{ category: "Çay", vat: 5 }] });
    expect(a.store.lostRates).toEqual(["Çay"]);
  });
});
