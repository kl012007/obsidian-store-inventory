import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { build, choose, columnsOf, defaultPlan, Entry, Format, Plan } from "../src/export";
import { changesFor, Incoming, openFile, putUnder, toItems } from "../src/import";
import * as lookup from "../src/lookup";
import { splitNote } from "../src/template";
import { speak } from "../src/words";
import { Device, wait } from "./device";

const X = "8690504000006";
const items = (name: string, data: string | Uint8Array, own: string[] = []): Incoming[] => {
  const o = openFile(name, typeof data === "string" ? strToU8(data) : data, own);
  return o.sheets.filter((s) => s.on).flatMap((s) => toItems(s, o.pictures).items);
};
afterEach(() => speak(""));

describe("lists from elsewhere", () => {
  it("a Turkish list from Excel, in its old encoding and with semicolons", () => {
    speak("tr");
    const text = "Ürün Adı;Marka;Tedarikçi;Barkod;Stok Miktarı;Kritik Stok;Alış Fiyatı;Satış Fiyatı;KDV;Raf No;Renk\nŞeker;Işık;Ada Gıda;8690504000006;1.250;20;18,50 TL;24,90;%10;B2;Beyaz\nPeynir;;;;3,5;;;400;1;B3;\n";
    const code: Record<string, number> = { ı: 0xfd, Ş: 0xde, ş: 0xfe, İ: 0xdd, ü: 0xfc, Ü: 0xdc, ç: 0xe7 };
    const [a, b] = items("urunler.csv", Uint8Array.from([...text].map((c) => code[c] ?? c.charCodeAt(0))));
    expect(a.props).toEqual({ title: "Şeker", brand: "Işık", supplier: "Ada Gıda", barcode: X, received: 1250, minStock: 20, buyPrice: 18.5, sellPrice: 24.9, vat: 10, location: "B2", renk: "Beyaz" });
    expect(b.props).toMatchObject({ title: "Peynir", received: 3.5, sellPrice: 400, vat: 1, location: "B3" });
  });
  it("an English one", () => {
    const [a] = items("x.csv", 'Product name,Vendor,UPC,Qty,Reorder level,Cost,Retail price,SKU,Comments\nTea,Ada,036000291452,"1,200",5,$1.50,$2.99,TEA-1,Fragile\n');
    expect(a).toMatchObject({ notes: "Fragile", props: { title: "Tea", supplier: "Ada", barcode: "0036000291452", received: 1200, minStock: 5, buyPrice: 1.5, sellPrice: 2.99, sku: "TEA-1" } });
  });
  it("takes a type of product for its category", () => expect(items("x.csv", "Name,Type\nTea,Drinks\n")[0].props).toEqual({ title: "Tea", category: "Drinks" }));
  it("a bare list of barcodes, or of names", () => {
    expect(items("Pasted.txt", `${X}\n869 0504 000006\n036000291452\nTea\n`).map((i) => i.props.barcode ?? i.props.title)).toEqual([X, X, "0036000291452", "Tea"]);
    expect(items("Pasted.txt", "Tea\nSugar\n").map((i) => i.props.title)).toEqual(["Tea", "Sugar"]);
    expect(items("x.json", `["Tea","${X}"]`).map((i) => i.props.barcode ?? i.props.title)).toEqual(["Tea", X]);
  });
  it("codes that a spreadsheet took the zeros from, and those it broke", () => {
    const o = openFile("x.csv", strToU8("Name,Barcode\nTea,36000291452\nOther,8.69050E+12\n"));
    const { items: list, bad } = toItems(o.sheets[0]);
    expect(list.map((i) => i.props.barcode)).toEqual(["0036000291452", undefined]);
    expect(bad).toBe(1);
  });
  it("says clearly what it can't read", () => {
    expect(() => openFile("a.xls", Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0]))).toThrow(/\.xlsx/);
    expect(() => openFile("a.pdf", strToU8("%PDF-1.7"))).toThrow(/PDF/);
    expect(() => openFile("a.json", strToU8("{oops"))).toThrow(/mistake/);
    expect(() => openFile("a.html", strToU8("<html>"))).toThrow(/can't be read/);
    expect(() => openFile("a.md", strToU8("hello"))).toThrow(/isn't about/);
    expect(openFile("a.csv", strToU8("")).sheets).toEqual([]);
  });
});

describe("there and back", () => {
  const item = (name: string, props: Record<string, unknown>): Entry => ({
    path: `Store/${name}.md`, name, props: { type: "store-item", title: name, added: "2026-01-02", ...props }, text: 'Mine\n\n## Notes\n\nGood; "really"', content: "",
  });
  const list = [
    item("Çay", { barcode: X, sku: "TEA-1", category: "İçecek", brand: "Rize", supplier: "Ada, Jr.", unit: "kg", location: "A 3", received: 14, stock: 12.5, minStock: 5, sellPrice: 1250.5, buyPrice: 90, vat: 10, column: 3, box: "007" }),
    item("Süt", { itemId: "11111111-1111-4111-8111-111111111111", allergens: ["Milk", "Lactose"], received: 1500, stock: 1500 }),
    item("=", { received: 0, stock: 0, url: "https://example.com/x" }),
  ];
  const all = columnsOf(list);
  const back = (format: Format, more: Partial<Plan> = {}, entries = list) => {
    const plan = { ...defaultPlan(","), format, columns: all, ...more };
    const { data, extension } = build(plan, choose(entries, plan), "List");
    speak("");
    return items(`List.${extension}`, data, Object.keys(Object.assign({}, ...list.map((e) => e.props))));
  };
  // How many there are is what came in, for a store that hasn't sold them yet.
  const want = ["=", "Çay", "Süt"].map((n) => {
    const { type: _, stock, added: __, ...rest } = list.find((e) => e.name === n)!.props;
    return { ...rest, received: stock };
  });
  // Text files don't know numbers from text, nor a list from its text.
  const loose = (p: Record<string, unknown>) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : ["column", "box"].includes(k) ? String(v) : v]));

  it.each((["xlsx", "csv", "sqlite", "json"] as const).flatMap((f) => (["en", "tr"] as const).map((l) => [f, l] as const)))("%s in %s", (format, language) => {
    speak(language);
    const got = back(format);
    expect(got.map((i) => loose(i.props))).toEqual(want.map(loose));
    expect(got[0].body).toContain('## Notes\n\nGood; "really"');
  });
  it("notes, with their photos", () => {
    const photo = { path: "Store/Photos/k.jpg", data: new Uint8Array([9, 8, 7]) };
    const e = { ...list[0], photo, content: '---\ntype: "store-item"\ntitle: "K"\nbrand: "S"\nphoto: "[[Store/Photos/k.jpg]]"\nmine: 1\n---\n```store-inventory\n```\n\nText\n' };
    const [got] = back("notes", {}, [e]);
    expect(got).toMatchObject({ body: "```store-inventory\n```\n\nText", props: { title: "K", brand: "S", mine: 1 } });
    expect([...(got.picture ?? [])]).toEqual([9, 8, 7]);
  });
  it("photos in a database and in a zip", () => {
    const pictured = [{ ...list[0], photo: { path: "Store/Photos/k.jpg", data: new Uint8Array([9, 8, 7]) } }, list[1]];
    for (const format of ["sqlite", "xlsx", "csv"] as const) expect(back(format, { photos: true }, pictured).map((i) => i.picture?.length), format).toEqual([3, undefined]);
  });
});

describe("what changes on something that is there", () => {
  const have = { title: "Tea", brand: null, sellPrice: 50, received: 0 };
  const from: Incoming = { props: { title: "TEA", brand: "Rize", sellPrice: 60, minStock: 5 } };
  it("fills only what is empty", () => expect(changesFor(have, from, "fill")).toEqual({ brand: "Rize", minStock: 5 }));
  it("or lets the file win", () => expect(changesFor(have, from, "update")).toEqual({ title: "TEA", brand: "Rize", sellPrice: 60, minStock: 5 }));
  it("puts text under its heading, once, whatever language that is in", () => {
    const body = "```store-inventory\n```\n\n## Notes\n\n## Mine\nq\n";
    const once = putUnder(body, "Notes", "Good");
    expect(once).toBe("```store-inventory\n```\n\n## Notes\n\nGood\n\n## Mine\nq\n");
    expect(putUnder(once, "Notes", "Good")).toBe(once);
    expect(putUnder("Hi", "Notes", "Good")).toBe("Hi\n\n## Notes\n\nGood\n");
    expect(putUnder("## Notlar\n", "Notes", "Good")).toBe("## Notlar\n\nGood\n");
  });
});

describe("into the store", () => {
  let d: Device;
  beforeEach(() => {
    vi.useFakeTimers();
    d = new Device(null, 0, { savePhotos: true });
  });
  afterEach(() => {
    d.store.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const bring = async (list: Incoming[], how: "fill" | "update" | "skip" | "count" = "fill", lookItUp = false) => {
    const work = Promise.all(list.map((i) => d.store.bring(i, how, lookItUp)));
    await wait(5000);
    return (await work).map((r) => r.state);
  };
  const props = (name: string) => splitNote(d.text(`Store/Items/${name}.md`)!).props;
  const csv = `Name,Brand,Barcode,Stock,Price,Notes,Column\nTea,Rize,${X},8,50,Fragile,3\nNo Code,Ada,,,,,\n`;

  it("makes notes from the template, with what the file says", async () => {
    expect(await bring(items("x.csv", csv))).toEqual(["added", "added"]);
    expect(props("Tea")).toMatchObject({ type: "store-item", title: "Tea", barcode: X, stock: 8, received: 8, sellPrice: 50, column: 3 });
    expect(d.text("Store/Items/Tea.md")).toMatch(/```store-inventory\n```[^]*## Notes\n\nFragile/);
    expect(props("No Code")).toMatchObject({ stock: 0 });
    expect(props("No Code").itemId).toBeTruthy();
  });
  it("does nothing the second time, not even at the same moment", async () => {
    const list = items("x.csv", csv);
    expect((await bring([...list, ...list])).sort()).toEqual(["added", "added", "same", "same"]);
    const before = d.text("Store/Items/Tea.md");
    expect(await bring(list)).toEqual(["same", "same"]);
    expect(await bring(list, "skip")).toEqual(["same", "same"]);
    expect(d.text("Store/Items/Tea.md")).toBe(before);
    expect(d.notes()).toHaveLength(2);
  });
  it("can add up a delivery", async () => {
    await bring(items("x.csv", csv));
    expect(await bring(items("y.csv", `Barcode,Stock\n${X},12\n`), "count")).toEqual(["changed"]);
    expect(props("Tea")).toMatchObject({ stock: 20, received: 20, sellPrice: 50 });
  });
  it("takes the file's stock for what is there now, also after sales", async () => {
    await bring(items("x.csv", csv));
    const work = d.store.saveOrder({ id: "o", at: 1, date: "2026-12-26T14:05", included: true, lines: [{ item: X, title: "Tea", quantity: 3, price: 50 }], payments: {} });
    await wait(3000);
    await work;
    expect(props("Tea").stock).toBe(5);
    expect(await bring(items("y.csv", `Barcode,Stock\n${X},30\n`), "update")).toEqual(["changed"]);
    expect(props("Tea")).toMatchObject({ stock: 30, received: 33 });
  });
  it("completes what is there and keeps what was written", async () => {
    await d.write("Store/Items/T.md", `---\ntype: "store-item"\ntitle: "Tea"\nbarcode: "${X}"\nsellPrice: 45\nstock: 2\n---\nMy words\n`);
    await wait();
    expect(await bring(items("x.csv", csv).slice(0, 1))).toEqual(["changed"]);
    const { props: p, body } = splitNote(d.text("Store/Items/T.md")!);
    expect(p).toMatchObject({ brand: "Rize", sellPrice: 45, column: 3, stock: 2 });
    expect(body).toBe("My words\n\n## Notes\n\nFragile\n");
  });
  it("looks a bare barcode up only if asked to, and says so when it isn't known", async () => {
    const ask = vi.spyOn(lookup, "lookUp").mockResolvedValue(null);
    expect(await bring(items("Pasted.txt", `${X}\n`))).toEqual(["missing"]);
    expect(ask).not.toHaveBeenCalled();
    expect(await bring(items("Pasted.txt", `${X}\n`), "fill", true)).toEqual(["missing"]);
    ask.mockResolvedValue({ barcode: X, title: "Tea" });
    expect(await bring(items("Pasted.txt", `${X}\n`), "fill", true)).toEqual(["added"]);
    expect(props("Tea").barcode).toBe(X);
  });
  it("reads a zip of notes from another store", async () => {
    const zip = zipSync({ "Shop/Items/A.md": strToU8('---\ntype: "store-item"\ntitle: "A"\nstock: 4\nreceived: 9\n---\nHi'), "Shop/Orders/O.md": strToU8('---\ntype: "store-order"\n---\n') });
    expect(await bring(items("x.zip", zip))).toEqual(["added"]);
    expect(props("A")).toMatchObject({ stock: 4, received: 4 });
  });
});
