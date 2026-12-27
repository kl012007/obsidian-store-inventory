import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { idOf } from "../src/item";
import { clock, inPeriod, numberOf, Order, orderProps, parseRate, readOrder, refundFor, reportOf, settle, soldIn, stateOf, sumsOf, takeBack, undoReturns } from "../src/order";
import { ordersFile } from "../src/order-file";
import { bestSellers, salesOver } from "../src/sales";
import { splitNote } from "../src/template";
import { speak } from "../src/words";
import { Device, Link, wait } from "./device";

const X = "8690504000006";
const order = (more: Partial<Order> = {}): Order => ({
  id: "0f8fad5b-d9cb-469f-a165-70867728950e", at: 1_790_000_000_000, date: "2026-12-26T14:05", included: true, currency: "TRY",
  lines: [{ item: X, title: "Tea", quantity: 2, price: 250 }], payments: { cash: 200, card: 300 }, ...more,
});

describe("what an order adds up to", () => {
  it("knows how a payment was split", () => {
    expect(sumsOf(order())).toEqual({ net: 500, vat: 0, total: 500, count: 2, paid: 500, refunded: 0, due: 0, rates: [] });
    expect(stateOf(order())).toBe("paid");
    expect(stateOf(order({ payments: { cash: 200 } }))).toBe("unpaid");
    expect(sumsOf(order({ payments: { cash: 200 } })).due).toBe(300);
    expect(stateOf(order({ cancelled: true }))).toBe("cancelled");
  });
  it("finds the VAT in prices, or puts it on top, for each rate", () => {
    const lines = [{ item: "a", title: "A", quantity: 1, price: 120, vat: 20, buy: 50 }, { item: "b", title: "B", quantity: 3, price: 11, vat: 10, buy: 5 }, { item: "c", title: "C", quantity: 1, price: 7, buy: 7 }];
    expect(sumsOf({ lines, included: true, payments: {} })).toMatchObject({ total: 160, vat: 23, net: 137, profit: 65 });
    expect(sumsOf({ lines, included: false, payments: {} })).toMatchObject({ net: 160, vat: 27.3, total: 187.3 });
    expect(sumsOf({ lines: [...lines, { item: "d", title: "D", quantity: 1, price: 1 }], included: true, payments: {} }).profit).toBeUndefined();
    expect(sumsOf({ lines: [{ item: "a", title: "A", quantity: 3, price: 0.1 }], included: true, payments: { cash: 0.3 } })).toMatchObject({ total: 0.3, due: 0 });
  });
  it("gives back cash, and nothing else", () => {
    expect(settle(500, { cash: 200, card: 300 })).toEqual({ payments: { cash: 200, card: 300 } });
    expect(settle(500, { cash: 250, card: 300 })).toEqual({ payments: { cash: 200, card: 300 }, change: 50 });
    expect(settle(300, { cash: 50, card: 300 })).toEqual({ payments: { card: 300 }, change: 50 });
    expect(settle(500, { cash: 100 })).toEqual({ payments: { cash: 100 } });
    expect(() => settle(500, { card: 501 })).toThrow(/Only cash/);
  });
  it("reads a percentage", () => {
    expect([parseRate("20"), parseRate("%20"), parseRate("8,5 %"), parseRate(""), parseRate("abc"), parseRate(120), parseRate(0)]).toEqual([20, 20, 8.5, undefined, undefined, undefined, 0]);
  });
  it("adds up a day, for each currency", () => {
    const [euro, gone] = [order({ currency: "EUR", payments: { transfer: 500 } }), order({ cancelled: true })];
    const [first, second] = reportOf([order({ lines: [{ item: X, title: "Tea", quantity: 1, price: 250, buy: 100 }], payments: { cash: 100 } }), order(), euro, gone]);
    expect(first).toMatchObject({ currency: "TRY", orders: 2, count: 3, total: 750, cash: 300, card: 300, due: 150, profit: 150, unknown: 1 });
    expect(second).toMatchObject({ currency: "EUR", orders: 1, transfer: 500 });
    expect(soldIn([order(), euro, gone]).get(X)).toBe(4);
  });
  it("knows what was today", () => {
    const now = new Date(2026, 11, 26, 0, 5);
    expect(clock(now)).toBe("2026-12-26T00:05");
    expect([inPeriod("2026-12-26T00:01", "today", now), inPeriod("2026-12-25T23:59", "today", now), inPeriod("2026-12-20T10:00", "week", now), inPeriod("2026-12-19T10:00", "week", now), inPeriod("2026-11-30T10:00", "month", now), inPeriod("2020-01-01T10:00", "all", now)]).toEqual([true, false, true, false, false, true]);
  });
});

describe("something that comes back", () => {
  const when = "2026-12-28T10:00";
  const two = order({ lines: [{ item: X, title: "Tea", quantity: 2, price: 250, buy: 100, vat: 10 }, { item: "b", title: "Cup", quantity: 1, price: 100, buy: 40, vat: 20 }], payments: { card: 600 } });
  it("leaves the order with what was kept, and what was paid for it", () => {
    expect(refundFor(two, [1, 0])).toBe(250);
    const some = takeBack(two, [1, 0], "cash", when);
    expect(some.lines[0]).toMatchObject({ quantity: 1, returned: 1 });
    expect(some.refunds).toEqual([{ date: when, method: "cash", amount: 250 }]);
    expect(sumsOf(some)).toMatchObject({ total: 350, paid: 350, refunded: 250, due: 0, count: 2, vat: 39.4 });
    expect(stateOf(some)).toBe("paid");
    expect(orderProps(some)).toMatchObject({ items: ["1 × Tea", "1 × Cup"], total: 350, paid: 350, refunded: 250, card: 600, cash: -250, status: "paid" });
    expect(readOrder(orderProps(some))).toEqual(some);
    expect([soldIn([some]).get(X), soldIn([some]).get("b")]).toEqual([1, 1]);
    // The rest, later and to the card.
    const all = takeBack(some, [9, 1], "card", when);
    expect(all.lines.map((l) => [l.quantity, l.returned])).toEqual([[0, 2], [0, 1]]);
    expect(sumsOf(all)).toMatchObject({ total: 0, paid: 0, refunded: 600, due: 0, count: 0, rates: [], profit: 0 });
    expect([stateOf(all), soldIn([all]).size]).toEqual(["returned", 0]);
    expect(readOrder(orderProps(all))).toEqual(all);
    expect(orderProps(all)).toMatchObject({ status: "returned", items: ["2 × Tea", "1 × Cup"], total: 0 });
    expect(undoReturns(all)).toEqual(two);
  });
  it("only gives back what was paid", () => {
    const open = { ...two, payments: { cash: 400 } };
    expect(refundFor(open, [1, 0])).toBe(50);
    expect(sumsOf(takeBack(open, [1, 0], "cash", when))).toMatchObject({ total: 350, paid: 350, due: 0 });
    expect(refundFor({ ...two, payments: {} }, [1, 0])).toBe(0);
    expect(sumsOf(takeBack({ ...two, payments: {} }, [1, 0], "cash", when))).toMatchObject({ total: 350, due: 350 });
    expect(refundFor({ ...two, included: false, payments: { card: 670 } }, [0, 1])).toBe(120);
  });
  it("counts weighed things without leftovers of computer arithmetic", () => {
    const kilo = order({ lines: [{ item: X, title: "Cheese", quantity: 0.3, unit: "kg", price: 400 }], payments: { cash: 120 } });
    expect(takeBack(kilo, [0.1], "cash", when).lines[0]).toMatchObject({ quantity: 0.2, returned: 0.1 });
  });
  it("is left out of what was sold", () => {
    const all = takeBack(two, [2, 1], "cash", when);
    const some = takeBack(two, [2, 0], "card", when);
    expect(reportOf([all, some])[0]).toMatchObject({ orders: 1, count: 1, total: 100, refunded: 1100, card: 700, cash: -600, due: 0 });
    expect(bestSellers([all, some]).map((s) => [s.item, s.quantity])).toEqual([["b", 1]]);
    expect(salesOver([all, some], "all", new Date(2026, 11, 28)).slots.reduce((n, s) => n + s.orders, 0)).toBe(1);
  });
  it("isn't trusted either when it comes from elsewhere", () => {
    const odd = { ...order(), lines: [{ item: X, title: "Tea", quantity: 1, returned: -3, price: 2 }], refunds: [null, { date: "x", method: "cash", amount: 1 }, { date: when, method: "gold", amount: 1 }, { date: when, method: "cash", amount: -1 }] };
    const read = readOrder({ type: "store-order", orderId: "a", data: JSON.stringify(odd) })!;
    expect([read.refunds, read.lines[0].returned]).toEqual([undefined, undefined]);
  });
});

describe("the note of an order", () => {
  it("comes back as it was", () => {
    const o = order({ customer: "Ali", seller: "Phone", change: 50 });
    const props = orderProps(o);
    expect(props).toMatchObject({ type: "store-order", orderId: o.id, title: `Order ${numberOf(o)}`, items: ["2 × Tea"], total: 500, cash: 200, card: 300, status: "paid", currency: "TRY" });
    expect(numberOf(o)).toBe("261226-0F8F");
    expect(readOrder(props)).toEqual(o);
    expect(idOf(props)).toBe(o.id);
    const cheaper = orderProps(order({ payments: { card: 500 } }), { ...props, mine: "kept" });
    expect(cheaper).toMatchObject({ mine: "kept", card: 500 });
    expect("cash" in cheaper || "change" in cheaper || "customer" in cheaper).toBe(false);
  });
  it("doesn't trust what is in it", () => {
    expect(readOrder({ type: "store-order", orderId: "a", data: "{" })).toBeNull();
    expect(readOrder({ type: "store-order", orderId: "a", data: "null" })).toBeNull();
    expect(readOrder({ type: "store-item", data: JSON.stringify(order()) })).toBeNull();
    const odd = { ...order(), lines: [null, { item: X, title: 5, quantity: 0, price: 1 }, { item: X, title: "", quantity: 1, price: -1 }, { item: X, quantity: 1, price: 2 }], payments: { cash: "7", card: 2, gold: 9 } };
    expect(readOrder({ type: "store-order", orderId: "a", data: JSON.stringify(odd) })).toMatchObject({ id: "a", lines: [{ item: X, title: X, quantity: 1, price: 2 }], payments: { card: 2 } });
  });
  it("keeps weights and units", () => {
    const o = order({ lines: [{ item: X, title: "Cheese", quantity: 0.35, unit: "kg", price: 400 }], payments: { cash: 140 } });
    expect(orderProps(o)).toMatchObject({ items: ["0.35 kg × Cheese"], count: 1, total: 140 });
    expect(readOrder(orderProps(o))).toEqual(o);
    expect(soldIn([o, o]).get(X)).toBe(0.7);
  });
  it("keeps the title it was made with, whatever language it is saved in later", () => {
    const props = orderProps(order());
    speak("tr");
    expect(orderProps(order({ cancelled: true }), props).title).toBe(props.title);
    expect(orderProps(order()).title).toBe("Sipariş 261226-0F8F");
    speak("");
  });
  it.each(["en", "tr"] as const)("can be exported to Excel (%s)", (language) => {
    speak(language);
    const files = unzipSync(ordersFile([order({ lines: [{ item: X, title: "Tea", quantity: 2, price: 250, buy: 100, vat: 10 }] }), order({ cancelled: true })]));
    speak("");
    const [orders, items] = [1, 2].map((n) => strFromU8(files[`xl/worksheets/sheet${n}.xml`]));
    expect(strFromU8(files["xl/workbook.xml"])).toContain(language === "tr" ? "Siparişler" : "Orders");
    expect(orders).toContain(language === "tr" ? "Kâr" : "Profit");
    expect(orders).toContain(language === "tr" ? "iptal edildi" : "cancelled");
    expect(orders).toContain("<v>254.55</v>"); // 500 without the VAT, less 200
    expect(items).toContain("8690504000006");
  });
});

let link: Link;
let a: Device;
let b: Device;
const add = async (d: Device, title = "Tea", barcode = X) => (await d.store.add({ title, barcode, brand: "Rize" }, { goods: { stock: 1 } })).file!;
const props = (d: Device, path: string) => splitNote(d.text(path)!).props;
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
  vi.restoreAllMocks();
});

describe("a store", () => {
  beforeEach(async () => {
    a = new Device(link, 0);
    b = new Device(link, 1);
    await a.use({ currency: "TRY", vat: 10 });
  });

  it("counts every scan", async () => {
    await add(a);
    await wait();
    expect(await a.store.addCode(X)).toMatchObject({ state: "exists", stock: 2 });
    expect((await a.store.addCode(X)).stock).toBe(3);
  });
  it("takes what is sold out of the stock, and puts a cancelled order back", async () => {
    const file = await add(a);
    await wait();
    await a.store.saveGoods(file, { stock: 5, sell: 250, buy: 100 });
    await wait();
    const note = await a.store.saveOrder(order());
    expect(note.path).toBe("Store/Orders/Order 261226-0F8F.md");
    expect(a.store.goodsOf(props(a, file.path))).toMatchObject({ received: 5, stock: 3, sell: 250, buy: 100, vat: 10 });
    await wait();
    expect(props(a, file.path).stock).toBe(3);
    await a.store.saveOrder(order({ cancelled: true }), note);
    await wait();
    expect(props(a, file.path).stock).toBe(5);
    expect(props(a, note.path).status).toBe("cancelled");
    // Counting by hand after a sale.
    await a.store.saveOrder(order(), note);
    await wait();
    await a.store.saveGoods(file, { stock: 10 });
    await wait();
    expect(props(a, file.path)).toMatchObject({ stock: 10, received: 12 });
    // Orders are no items.
    expect(a.store.entries().length).toBe(1);
  });
  it("puts what comes back in stock again", async () => {
    const file = await add(a);
    await wait();
    await a.store.saveGoods(file, { stock: 5 });
    await wait();
    const note = await a.store.saveOrder(order());
    await wait();
    await a.store.saveOrder(takeBack(order(), [1], "cash", "2026-12-28T10:00"), note);
    await wait();
    expect(props(a, file.path)).toMatchObject({ received: 5, stock: 4 });
    expect(props(a, note.path)).toMatchObject({ total: 250, refunded: 250 });
    await a.store.saveOrder(undoReturns(a.store.orders()[0].order), note);
    await wait();
    expect(props(a, file.path).stock).toBe(3);
    expect("refunded" in props(a, note.path)).toBe(false);
  });
  it("still knows what was sold after the barcode was corrected", async () => {
    const file = await add(a);
    await wait();
    await a.store.saveOrder(order());
    await wait();
    await a.store.edit(file, { ...a.store.read(file), barcode: "0036000291452" });
    await wait();
    expect(props(a, file.path)).toMatchObject({ barcode: "0036000291452", soldAs: [X], stock: -1 });
  });
});

describe("two devices that sell", () => {
  beforeEach(async () => {
    a = new Device(link, 0);
    b = new Device(link, 1);
    await add(a);
    await a.use({ currency: "TRY", vat: 10 });
    await a.store.saveGoods(a.store.notes().get(X)!, { stock: 10, sell: 250 });
    link.set(true);
    await wait();
  });
  const tea = (d: Device) => d.store.notes().get(X)!;

  it("share how the store sells, whoever changes it", async () => {
    expect(b.settings.stores[0]).toMatchObject({ currency: "TRY", vat: 10 });
    expect(props(b, tea(b).path)).toMatchObject({ stock: 10, sellPrice: 250 });
    await b.use({ currency: "EUR" });
    await wait();
    expect(a.settings.stores[0].currency).toBe("EUR");
    expect(a.settings.stores[0].vat).toBeUndefined();
  });
  it("sees an order from the other one, and counts it once", async () => {
    await b.store.saveOrder(order({ seller: "Phone" }));
    await wait();
    expect(a.store.orders().map((o) => o.order)).toEqual([order({ seller: "Phone" })]);
    expect([props(a, tea(a).path).stock, props(b, tea(b).path).stock]).toEqual([8, 8]);
    expect(a.notes()).toEqual(b.notes());
  });
  it("sees what came back on the other one", async () => {
    await a.store.saveOrder(order());
    await wait();
    const there = b.store.orders()[0];
    await b.store.saveOrder(takeBack(there.order, [1], "card", "2026-12-28T10:00"), there.file);
    await wait();
    expect(a.store.orders()[0].order.refunds).toHaveLength(1);
    expect([props(a, tea(a).path).stock, props(b, tea(b).path).stock]).toEqual([9, 9]);
    expect(a.notes()).toEqual(b.notes());
  });
  it("adds up what both sold while they were apart", async () => {
    link.set(false);
    await a.store.saveOrder(order({ id: "aaaaaaaa-0000-4000-8000-000000000000" }));
    await b.store.saveOrder(order({ id: "bbbbbbbb-0000-4000-8000-000000000000", lines: [{ item: X, title: "Tea", quantity: 3, price: 240 }], payments: {} }));
    await wait();
    expect([props(a, tea(a).path).stock, props(b, tea(b).path).stock]).toEqual([8, 7]);
    link.set(true);
    await wait(60_000);
    expect([props(a, tea(a).path).stock, props(b, tea(b).path).stock]).toEqual([5, 5]);
    expect(a.store.orders().length).toBe(2);
    // Nothing goes back and forth.
    const n = link.sent.length;
    await wait(60_000);
    expect(link.sent.length).toBe(n);
  });
  it("agrees on an order that was changed on both", async () => {
    const mine = await a.store.saveOrder(order());
    await wait();
    link.set(false);
    await a.store.saveOrder(order({ payments: { card: 500 } }), mine);
    await wait(5000);
    const theirs = b.store.orders()[0];
    await b.store.saveOrder(order({ payments: { cash: 100 }, cancelled: true }), theirs.file);
    await wait();
    link.set(true);
    await wait(60_000);
    const now = [a, b].map((d) => props(d, d.store.orders()[0].file.path));
    expect(now[0]).toEqual(now[1]);
    expect(now[0]).toMatchObject({ status: "cancelled", cash: 100 });
    expect(now[0]).not.toHaveProperty("card");
  });
  it("asks another device to take orders", async () => {
    a.sync.askForOrders(a.store);
    await wait();
    expect(b.takeOrders).toHaveBeenCalledWith(expect.objectContaining({ id: "main", currency: "TRY" }), expect.any(String));
  });
});
