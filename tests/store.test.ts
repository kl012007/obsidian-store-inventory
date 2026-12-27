import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { idOf, levelOf } from "../src/item";
import type { Order } from "../src/order";
import { imageType, photoName } from "../src/store";
import { applyTemplate, render, splitNote, starter, STARTERS } from "../src/template";
import { speak } from "../src/words";
import { Device, wait } from "./device";

const X = "8690504000006";
const Y = "0036000291452";
const hostile = { title: `- "Foo": bar #x's [y] {{date}} IŞIK İĞDE`, brand: "A: B", description: "First $&\n---\n# {{title}}", barcode: X, category: "Tea" };

describe("filling in a template", () => {
  it.each([...STARTERS])("keeps any name as it is (%s)", (name) => {
    const { props } = splitNote(render(starter(name), hostile, "[[c.jpg]]"));
    expect(props).toMatchObject({ type: "store-item", title: hostile.title, brand: "A: B", barcode: X, photo: "[[c.jpg]]" });
  });
  it("puts text in as it is, once", () => {
    expect(splitNote(render("{{description}}|{{ category }}|{{nope}}|{{sku}}", hostile, undefined)).body).toBe(`${hostile.description}|Tea|{{nope}}|`);
  });
  it("lets a template set properties, with or without placeholders", () => {
    const template = '---\ntype: other\nname: {{title}}\nboth: "{{category}}: {{title}}"\nsupplier: Ada\nbrand:\nmine: 1\n---\n';
    const { props } = splitNote(render(template, { ...hostile, supplier: "Can" }, undefined));
    expect(props).toMatchObject({ type: "store-item", name: hostile.title, both: `Tea: ${hostile.title}`, supplier: "Ada", brand: "A: B", mine: 1 });
  });
});

describe("adding a template to a note", () => {
  const item = render(starter("Item"), { title: "Other", brand: "X" }, undefined);
  it.each([
    ["a full note", '---\ntitle: "Mine"\nstock: 5\n---\n```store-inventory\n```\n\n## notes\nGood\n### More\n> q\n'],
    ["no properties", "Just text\n\n---\nmore\n---\n"],
    ["an empty note", ""],
  ])("keeps everything in %s, and does nothing the second time", (_, before) => {
    const once = applyTemplate(before, item);
    for (const l of splitNote(before).body.split("\n")) expect(once).toContain(l);
    expect(splitNote(once).props).toMatchObject(splitNote(before).props);
    expect(once.match(/^#+ notes/gim)).toHaveLength(1);
    expect(once.match(/```store-inventory/g)).toHaveLength(1);
    expect(applyTemplate(once, item)).toBe(once);
  });
});

describe("low stock", () => {
  it("starts at the item's own number, and ends in none left", () => {
    expect([levelOf({ stock: 6, low: 5 }), levelOf({ stock: 5, low: 5 }), levelOf({ stock: 1, low: 5 }), levelOf({ stock: 0, low: 5 }), levelOf({ stock: -2, low: 5 })]).toEqual(["ok", "low", "low", "out", "out"]);
    // Without a number nothing is said until it is gone.
    expect([levelOf({ stock: 1 }), levelOf({ stock: 0 }), levelOf({ stock: 0.2, low: 0 })]).toEqual(["ok", "out", "ok"]);
  });
});

describe("the store", () => {
  let d: Device;
  beforeEach(() => {
    vi.useFakeTimers();
    d = new Device(null, 0, { savePhotos: true });
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("broken")) return new Response("<html>");
      const image = new Uint8Array(2000);
      image.set([0xff, 0xd8]);
      return new Response(image);
    });
  });
  afterEach(() => {
    d.store.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    speak("");
  });
  const run = async <T>(work: Promise<T>): Promise<T> => {
    await wait(3000);
    return work;
  };
  const props = (path = d.notes()[0]) => splitNote(d.text(path)!).props;
  const sale = (quantity: number, more: Partial<Order> = {}): Order => ({
    id: crypto.randomUUID(), at: 1_790_000_000_000, date: "2026-12-26T14:05", included: true, lines: [{ item: X, title: "Tea", quantity, price: 50 }], payments: { cash: 50 * quantity }, ...more,
  });

  it("finds an item again right after adding it, and after Obsidian has read it", async () => {
    const tea = { title: "Çay Işık", brand: "Rize", barcode: X };
    expect((await d.store.add(tea)).state).toBe("added");
    expect((await d.store.add(tea)).state).toBe("exists");
    await wait(100);
    expect((await d.store.add(tea)).state).toBe("exists");
    expect((await d.store.add({ title: "ÇAY IŞIK", brand: "rize" })).state).toBe("exists");
  });
  it("keeps two sizes with one name apart by their barcodes", async () => {
    await run(d.store.add({ title: "Tea", barcode: X }));
    expect((await run(d.store.add({ title: "Tea", barcode: Y }))).state).toBe("added");
    expect(d.notes()).toHaveLength(2);
  });
  it("finds one by its barcode or by the store's own code", async () => {
    const { file } = await run(d.store.add({ title: "Tea", barcode: X, sku: "TEA-1" }));
    expect([d.store.byCode(X), d.store.byCode("tea-1"), d.store.byCode(Y)]).toEqual([file, file, undefined]);
  });
  it("doesn't add an unknown barcode without a name, and counts a known one", async () => {
    expect((await run(d.store.addCode(X))).state).toBe("missing");
    expect(d.notes()).toEqual([]);
    await run(d.store.add({ title: "Tea", barcode: X }, { goods: { stock: 1 } }));
    expect(await run(d.store.addCode(X))).toMatchObject({ state: "exists", stock: 2 });
    // Where it was put, too.
    expect(await run(d.store.addCode(X, [{ name: "shelf", value: "3" }]))).toMatchObject({ stock: 3 });
    expect(props()).toMatchObject({ stock: 3, received: 3, shelf: 3 });
    // Only if that was chosen.
    expect((await run(d.store.addCode(X, [], false))).stock).toBeUndefined();
    expect(props().stock).toBe(3);
  });
  it("gives a new item the store's number for low stock, unless it says its own", async () => {
    await d.use({ currency: "TRY", low: 5 });
    await run(d.store.add({ title: "A" }));
    await run(d.store.add({ title: "B" }, { goods: { low: 2 } }));
    await run(d.store.add({ title: "C" }, { goods: { low: null } }));
    expect(["A", "B", "C"].map((n) => props(`Store/Items/${n}.md`).minStock)).toEqual([5, 2, undefined]);
  });
  it("becomes low by selling, and is fine again after cancelling", async () => {
    const { file } = await run(d.store.add({ title: "Tea", barcode: X }, { goods: { stock: 6, low: 5, sell: 50, buy: 30 } }));
    const level = () => levelOf(d.store.goodsOf(props()));
    expect(level()).toBe("ok");
    const order = sale(2);
    const note = await run(d.store.saveOrder(order));
    expect([props().stock, level()]).toEqual([4, "low"]);
    await run(d.store.saveOrder(sale(4)));
    expect([props().stock, level()]).toEqual([0, "out"]);
    await run(d.store.saveOrder({ ...order, cancelled: true }, note));
    expect([props().stock, level()]).toEqual([2, "low"]);
    await run(d.store.saveGoods(file!, { stock: 20 }));
    expect([props().stock, props().received, level()]).toEqual([20, 24, "ok"]);
  });
  it("keeps the stock of a note that was written by hand, also after a sale", async () => {
    await d.write("Store/Items/Tea.md", `---\ntype: "store-item"\ntitle: "Tea"\nbarcode: "${X}"\nstock: 7\n---\ntext`);
    await wait();
    expect(props()).toMatchObject({ stock: 7, received: 7 });
    await run(d.store.saveOrder(sale(2)));
    await wait();
    expect(props()).toMatchObject({ stock: 5, received: 7 });
  });
  it("counts weighed things without leftovers of computer arithmetic", async () => {
    await run(d.store.add({ title: "Tea", barcode: X, unit: "kg" }, { goods: { stock: 1 } }));
    for (let n = 0; n < 3; n++) await run(d.store.saveOrder(sale(0.1)));
    expect(props().stock).toBe(0.7);
  });
  it("still knows what was sold after the barcode was corrected", async () => {
    const { file } = await run(d.store.add({ title: "Tea", barcode: X }, { goods: { stock: 5 } }));
    await run(d.store.saveOrder(sale(2)));
    await run(d.store.edit(file!, { ...d.store.read(file!), barcode: Y }));
    await wait();
    expect(props()).toMatchObject({ barcode: Y, soldAs: [X], stock: 3 });
  });
  it("changes and empties details, and offers what others have", async () => {
    const { file } = await run(d.store.add({ title: "Tea", brand: "Rize", category: "Drinks" }));
    await run(d.store.add({ title: "Cola", category: "Drinks" }));
    await run(d.store.add({ title: "Soap", category: "Cleaning" }));
    expect(d.store.valuesOf("category")).toEqual(["Drinks", "Cleaning"]);
    await run(d.store.edit(file!, { ...d.store.read(file!), brand: "", supplier: "Ada" }, undefined, { sell: 12.5 }));
    expect(props("Store/Items/Tea.md")).toMatchObject({ title: "Tea", supplier: "Ada", category: "Drinks", sellPrice: 12.5 });
    expect(props("Store/Items/Tea.md")).not.toHaveProperty("brand");
  });
  it("saves a photo, and tries the next one when it isn't an image", async () => {
    const { file } = await run(d.store.add({ title: "Tea", barcode: X, photos: ["https://example.com/broken", "https://example.com/ok"] }));
    expect(props(file!.path).photo).toBe(`[[Store/Photos/Tea ${X}.jpg]]`);
    expect(d.vault.files.has(`Store/Photos/Tea ${X}.jpg`)).toBe(true);
  });
  it("makes its folders and tables in the language it was made in, and keeps them", async () => {
    speak("tr");
    const tr = new Device(null, 0, { language: "tr" });
    expect(tr.settings.stores[0]).toMatchObject({ name: "Mağaza", folder: "Mağaza", names: "tr", template: "Ürün", currency: "TRY" });
    speak("en");
    const { file } = await run(tr.store.add({ title: "Çay" }));
    expect(file!.path).toBe("Mağaza/Ürünler/Çay.md");
    expect(tr.text("Mağaza/Mağaza.base")).toMatch(/name: "Ürünler"[^]*name: "Kategoriye göre"[^]*name: "Sipariş verilecek"/);
    expect(tr.text("Mağaza/Şablonlar/Ürün.md")).toContain("## Notlar");
    expect(tr.text("Mağaza/Siparişler.base")).toContain('displayName: "Müşteri"');
    tr.store.stop();
  });

  it("knows an item by its barcode in any form, or by its own id", () => {
    const type = "store-item";
    expect(idOf({ type, barcode: "869 0504 000006", itemId: "u" })).toBe(X);
    expect(idOf({ type, barcode: Number(X) })).toBe(X);
    expect(idOf({ type, itemId: "u", title: "T" })).toBe("u");
    expect(idOf({ type, title: "IŞIK", brand: "X" })).toBe(idOf({ type, title: "ışık", brand: "x" }));
    expect(idOf({ type: "book", title: "T", isbn: X })).toBeNull(); // a note of the plugin that this one comes from
  });
  it("only takes plain names of real images as photos", () => {
    for (const bad of ["../a.jpg", "a/b.jpg", "a\\b.jpg", ".a.jpg", "a.svg", "a.jpg.md", "", null]) expect(photoName(bad)).toBeNull();
    expect(photoName("Çay (2).jpg")).toBe("Çay (2).jpg");
    expect(imageType(new TextEncoder().encode("<html>".padEnd(2000)).buffer as ArrayBuffer)).toBeNull();
  });
});
