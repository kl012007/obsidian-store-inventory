import { describe, expect, it } from "vitest";
import { fold } from "../src/codes";
import type { Entry } from "../src/export";
import { duplicates, find, near, toDoc } from "../src/find";

const e = (title: string, props: Record<string, unknown> = {}, text = ""): Entry => ({ path: `Store/${title}.md`, name: title, props: { type: "store-item", title, ...props }, text });
const all = [
  e("Çay Tiryaki", { brand: "Rize", barcode: "8690504000006", category: "İçecek", supplier: "Ada Gıda", sellPrice: 120, stock: 4, shelf: "B", column: 3, added: "2026-01-01" }, "Ask them for the new package next time, because the old one rips."),
  e("Süt", { brand: "Pınar", category: "İçecek", unit: "l", sellPrice: 45, stock: 12, added: "2026-01-03" }),
  e("Tea", { brand: "Lipton", barcode: "0036000291452", sku: "TEA-100", sellPrice: 80, stock: 0, added: "2026-01-02" }),
  e("Green Tea", { brand: "Lipton", sellPrice: 95 }),
  e("Tea", { brand: "Doğuş", format: "Blu-tack" }),
  e("Şımarık Şekerleme", { brand: "Tarkan" }),
];
const docs = all.map(toDoc);
for (const d of docs) d.text = fold(d.entry.text ?? "");
const names = (q: string) => find(docs, q).map((m) => `${m.doc.entry.props.brand as string} ${m.doc.entry.props.title as string}`);

describe("searching the store", () => {
  it("by name, brand and both, without Turkish letters or accents", () => {
    expect(names("cay")).toEqual(["Rize Çay Tiryaki"]);
    expect(names("rize TİRYAKİ")).toEqual(["Rize Çay Tiryaki"]);
    expect(names("SUT")).toEqual(["Pınar Süt"]);
    expect(names("PINAR")).toEqual(["Pınar Süt"]);
    expect(names("simarik")).toEqual(["Tarkan Şımarık Şekerleme"]);
    expect(names("lipton")).toEqual(["Lipton Tea", "Lipton Green Tea"]);
  });
  it("puts what is called exactly that first", () => {
    expect(names("tea")).toHaveLength(3);
    expect(names("tea").slice(-1)).toEqual(["Lipton Green Tea"]);
  });
  it("by barcode and stock code, whole and in part", () => {
    for (const q of ["8690504000006", "869 0504 000006", "0504000", "869050"]) expect(names(q), q).toEqual(["Rize Çay Tiryaki"]);
    expect(names("036000291452")).toEqual(["Lipton Tea"]);
    expect(names("tea-100")).toEqual(["Lipton Tea"]);
    expect(names("8690000000005")).toEqual([]);
  });
  it("while typing, and with typing mistakes", () => {
    for (const q of ["tiry", "tiriaki", "Tiryaik"]) expect(names(q), q).toEqual(["Rize Çay Tiryaki"]);
    expect(names("sekrleme")).toEqual(["Tarkan Şımarık Şekerleme"]);
    expect(names("xyz")).toEqual([]);
    expect(near("milk", "mlik", 1)).toBe(true);
    expect(near("milk", "salt", 1)).toBe(false);
  });
  it("by other details, and in one of them only, in both languages", () => {
    expect(names("column 3")).toEqual(["Rize Çay Tiryaki"]);
    expect(names("column:3")).toEqual(["Rize Çay Tiryaki"]);
    for (const q of ["marka:lipton", "brand:lipton"]) expect(names(q)).toHaveLength(2);
    expect(names("fiyat:80-100")).toEqual(["Lipton Tea", "Lipton Green Tea"]);
    expect(names("stok:<5")).toEqual(["Lipton Tea", "Rize Çay Tiryaki"]);
    expect(names("price:100+")).toEqual(["Rize Çay Tiryaki"]);
    expect(names("tea -green marka:lipton")).toEqual(["Lipton Tea"]);
    expect(names('"green tea"')).toEqual(["Lipton Green Tea"]);
  });
  it("in what is written, with the place", () => {
    expect(find(docs, "package")[0].snippet).toBe("Ask them for the new package next time, because the old one rips.");
    expect(names("tiryaki rips")).toEqual(["Rize Çay Tiryaki"]);
  });
  it("is quick with a large store", () => {
    const many = Array.from({ length: 5000 }, (_, i) => toDoc(e(`Ürün ${i} ${["Çay", "Deniz", "Yol"][i % 3]}`, { brand: `Marka ${i % 300}`, category: "Gıda", supplier: "Bir Tedarikçi", barcode: "8690504000006" })));
    const at = performance.now();
    for (const q of ["d", "de", "den", "denz 42", "zzzzzzzz"]) find(many, q);
    expect((performance.now() - at) / 5).toBeLessThan(200);
  });
  it("shows the newest first without a query, and copes with odd ones", () => {
    expect(names("")[0]).toBe("Pınar Süt");
    for (const q of ['"', "-", ":", "a:", "(", "[x", "\\", "🎬", "brand:"]) expect(() => find(docs, q), q).not.toThrow();
  });
});

describe("duplicates", () => {
  it("says why something is one", () => {
    const list = [
      e("Tea", { brand: "Rize", barcode: "8690504000006" }), e("TEA box", { brand: "Rize", barcode: 8690504000006 }),
      e("Soap", { brand: "A", barcode: "0036000291452" }), e("SOAP", { brand: "a", barcode: "96385074" }),
      e("Milk", { unit: "l" }), e("Milk", { unit: "ml" }),
      e("Nail", { sku: "N1" }), e("Screw", { sku: "n1" }),
      e("Bread"), e("Bread"),
    ];
    expect(duplicates(list).map((d) => [d.why, d.entries.length])).toEqual([
      ["The same barcode in 2 notes", 2], ["The same stock code in 2 notes", 2], ["The same name in 2 notes, with different barcodes", 2], ["The same name in 2 notes", 2],
    ]);
  });
});
