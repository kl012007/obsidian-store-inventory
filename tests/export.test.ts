import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { build, cellOf, choose, columnLabel, columnsOf, defaultPlan, Entry, Plan, readPlans, usualColumns } from "../src/export";
import { writeCsv } from "../src/files/csv";
import { writeSqlite } from "../src/files/sqlite";

// Vite doesn't know this module of Node's yet.
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const { mkdtempSync, writeFileSync } = process.getBuiltinModule("node:fs");
const { tmpdir } = process.getBuiltinModule("node:os");
const open = (data: Uint8Array) => {
  const file = `${mkdtempSync(`${tmpdir()}/store-inventory-`)}/x.sqlite`;
  writeFileSync(file, data);
  return new DatabaseSync(file);
};

const item = (name: string, props: Record<string, unknown> = {}, more: Partial<Entry> = {}): Entry => ({ path: `Store/${name}.md`, name, props: { type: "store-item", title: name, ...props }, ...more });
const store = [
  item("Çay", { brand: "Rize", barcode: "8690504000006", category: "İçecek", sellPrice: 120, buyPrice: 90, stock: 3, minStock: 5, received: 10, added: "2026-01-02", column: 3 }),
  item("Süt", { brand: "Pınar", barcode: 36000291452, category: "İçecek", sellPrice: 45, stock: 20, minStock: 5, allergens: ["Milk", "Lactose"], photo: "[[Store/Photos/milk.jpg]]" }),
  item("Sabun", { category: "Cleaning", sellPrice: 30, stock: 0 }),
  item("=", { sellPrice: null, stock: 1 }),
];
const plan = (p: Partial<Plan> = {}): Plan => ({ ...defaultPlan(","), ...p });
const names = (p: Partial<Plan>) => choose(store, plan(p)).map((e) => e.name);
const text = (d: Uint8Array) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(d);

describe("choosing what to export", () => {
  it("goes by how many are left", () => {
    expect(names({})).toHaveLength(4);
    expect(names({ level: "low" })).toEqual(["Çay", "Sabun"]); // everything to reorder
    expect(names({ level: "out" })).toEqual(["Sabun"]);
  });
  it("goes by conditions", () => {
    expect(names({ filters: [{ prop: "allergens", op: "contains", value: "lact" }] })).toEqual(["Süt"]);
    expect(names({ filters: [{ prop: "sellPrice", op: "least", value: "30" }, { prop: "sellPrice", op: "most", value: "45" }] })).toEqual(["Sabun", "Süt"]);
    expect(names({ filters: [{ prop: "brand", op: "is", value: "PINAR" }] })).toEqual(["Süt"]);
    expect(names({ filters: [{ prop: "brand", op: "empty", value: "" }] })).toEqual(["=", "Sabun"]);
    expect(names({ filters: [{ prop: "column", op: "filled", value: "" }] })).toEqual(["Çay"]);
    expect(names({ filters: [{ prop: "added", op: "least", value: "2026-01-01" }] })).toEqual(["Çay"]);
  });
  it("ignores a condition that isn't filled in yet", () => expect(names({ filters: [{ prop: "title", op: "is", value: " " }] })).toHaveLength(4));
  it("sorts, with empty ones last both ways", () => {
    expect(names({ sort: "sellPrice" })).toEqual(["Sabun", "Süt", "Çay", "="]);
    expect(names({ sort: "sellPrice", down: true })).toEqual(["Çay", "Süt", "Sabun", "="]);
  });
  it("offers what is there, also your own properties", () => {
    const all = columnsOf(store);
    expect(all).toContain("column");
    expect(all).not.toContain("supplier");
    for (const hidden of ["@text", "received", "type"]) expect(usualColumns(all)).not.toContain(hidden);
    expect([columnLabel("minStock"), columnLabel("bestBefore")]).toEqual(["Low stock at", "Best before"]);
  });
  it("reads saved ones, and drops what isn't one", () => {
    const good = { name: "To reorder", plan: plan({ level: "low", columns: ["title"] }) };
    expect(readPlans(JSON.parse(JSON.stringify([good, null, { name: 3 }, { name: "x" }])))).toEqual([good]);
    expect(readPlans([{ name: "x", plan: { format: "toString", level: "x", filters: [null, { prop: "a", op: "nope", value: "" }] } }])[0].plan).toMatchObject({ format: "xlsx", level: "all", filters: [] });
    expect(readPlans(undefined)).toEqual([]);
  });
});

describe("cells", () => {
  it("keeps codes as text and takes the brackets off links", () => {
    expect(cellOf(store[1], "barcode")).toBe("0036000291452");
    expect(cellOf(store[1], "photo")).toBe("Store/Photos/milk.jpg");
    expect(cellOf(store[1], "allergens")).toBe("Milk, Lactose");
    expect(cellOf(store[3], "sellPrice")).toBeNull();
    expect(cellOf(item("x", { by: ["[[Ada]]", "[[p/Can|Can]]"] }), "by")).toBe("Ada, Can");
  });
  it("quotes CSV, and defuses formulas without touching a name like =", () => {
    const csv = (c: string, s: "," | ";" = ",") => writeCsv({ name: "", columns: ["a"], rows: [[c]] }, s).split("\r\n")[1];
    expect(csv('say "hi", you')).toBe('"say ""hi"", you"');
    expect(csv("a;b")).toBe("a;b");
    expect(csv("a;b", ";")).toBe('"a;b"');
    expect(csv("=")).toBe("=");
    expect(csv('=HYPERLINK("http://x")')).toBe('"\'=HYPERLINK(""http://x"")"');
  });
});

describe("files", () => {
  const make = (p: Partial<Plan>, list = store) => build(plan(p), choose(list, plan(p)), "My list");
  const photo = { path: "Store/Photos/milk.jpg", data: new Uint8Array([1, 2, 3]) };
  const pictured = store.map((e) => (e.name === "Süt" ? { ...e, photo } : e));

  it("Excel has one sheet, with dates as dates", () => {
    const { data, extension } = make({});
    const files = unzipSync(data);
    expect(extension).toBe("xlsx");
    expect(strFromU8(files["xl/workbook.xml"])).toMatch(/name="Items"/);
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
    expect(sheet).toContain("8690504000006</t>");
    expect(sheet).toMatch(/s="2"><v>46024<\/v>/); // 2 January 2026
    expect(new DOMParser().parseFromString(sheet, "application/xml").querySelector("parsererror")).toBeNull();
  });
  it("Excel survives strange characters and an empty store", () => {
    const { data } = make({}, [item('a<b>&"\u0001\ud800 _x0041_ 😀')]);
    expect(strFromU8(unzipSync(data)["xl/worksheets/sheet1.xml"])).toContain("a&lt;b&gt;&amp;&quot; _x005F_x0041_ 😀");
    expect(Object.keys(unzipSync(make({}, []).data))).toContain("xl/worksheets/sheet1.xml");
  });
  it("SQLite is a real database, with the photos in it", () => {
    const db = open(make({ format: "sqlite", photos: true }, pictured).data);
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    expect(db.prepare("SELECT title, barcode, stock FROM items WHERE brand = 'Rize'").get()).toEqual({ title: "Çay", barcode: "8690504000006", stock: 3 });
    expect(db.prepare("SELECT photoImage FROM items WHERE title = 'Süt'").get()).toEqual({ photoImage: photo.data });
    expect(db.prepare("SELECT count(*) n FROM items").get()).toEqual({ n: 4 });
  });
  it("SQLite holds long texts, many rows and names that only differ in case", () => {
    const rows = Array.from({ length: 3000 }, (_, i) => [`t${i}`, i % 50 ? null : "ş".repeat(i * 7), i / 4, i % 2 === 0]);
    const db = open(writeSqlite([{ name: 'a "b"', columns: ["Size", "size", "id", "on"], rows }]));
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    const back = db.prepare('SELECT * FROM "a ""b""" ORDER BY id').all();
    expect(back).toHaveLength(3000);
    expect(back[2950]).toEqual({ id: 2951, Size: "t2950", "size 2": "ş".repeat(20650), "id 2": 737.5, on: 1 });
  });
  it("CSV is one table that Excel reads as UTF-8", () => {
    const csv = text(make({ format: "csv", columns: ["title", "stock"], separator: ";", sort: "stock", down: true }).data);
    expect(csv.startsWith("\ufeffName;In stock\r\nSüt;20\r\n")).toBe(true);
  });
  it("JSON keeps lists and numbers", () => {
    const milk = (JSON.parse(text(make({ format: "json" }).data)) as Record<string, unknown>[]).find((x) => x.title === "Süt")!;
    expect(milk).toMatchObject({ allergens: ["Milk", "Lactose"], stock: 20, barcode: "0036000291452", photo: "Store/Photos/milk.jpg" });
    expect("supplier" in milk).toBe(false);
  });
  it("puts photos next to the table in a zip", () => {
    const { data, extension } = make({ format: "csv", photos: true, columns: ["title"] }, pictured);
    const files = unzipSync(data);
    expect(extension).toBe("zip");
    expect(Object.keys(files).sort()).toEqual(["My list.csv", "Photos/milk.jpg"]);
    expect(strFromU8(files["My list.csv"])).toContain("Süt,Photos/milk.jpg");
    expect(make({ format: "csv", photos: true }).extension).toBe("csv");
  });
  it("a web page has its photos inside and no code from names", () => {
    const html = text(make({ format: "html", photos: true }, [...pictured, item("<script>x</script>", { url: "https://www.a.com/b?c" })]).data);
    expect(html).toContain("data:image/jpeg;base64,AQID");
    expect(html).not.toContain("<script>");
    expect(html).toContain('<a href="https://www.a.com/b?c">a.com</a>');
  });
  it("Markdown stays a table", () => expect(text(make({ format: "md", columns: ["title"] }, [item("a|b\nc")]).data)).toContain("| a\\|b<br>c |"));
  it("notes are packed as they are", () => {
    const files = unzipSync(make({ format: "notes" }, [{ ...pictured[1], content: "---\ntype: store-item\n---\nHi" }]).data);
    expect(strFromU8(files["Store/Süt.md"])).toContain("Hi");
    expect([...files["Store/Photos/milk.jpg"]]).toEqual([1, 2, 3]);
  });
});
