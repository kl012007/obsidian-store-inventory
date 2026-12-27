import { describe, expect, it } from "vitest";
import { baseOf, ItemRecord, merge, parseRecord, safeName, stampOf } from "../src/sync-core";

const rec = (r: Partial<ItemRecord> = {}): ItemRecord => ({ id: "x", name: "Tea", props: { title: "T" }, body: "start", mtime: 1, ...r });
const s = (r: ItemRecord) => stampOf(r);
const start = rec();
const base = baseOf(start);

describe("noticing changes", () => {
  it("ignores key order, blank properties, line endings and outer whitespace", () => {
    const a = rec({ props: { a: 1, b: { d: 1, c: [1, 2] }, e: "", f: null, g: [] }, body: "x\r\ny\n" });
    const b = rec({ props: { b: { c: [1, 2], d: 1 }, a: 1 }, body: "x\ny" });
    expect(s(a)).toEqual(s(b));
  });
  it("sees false, zero, types and list order as differences", () => {
    const h = (v: unknown) => s(rec({ props: { v } }))[0];
    expect(new Set([h(false), h(0), h("0"), h(undefined), h([1, 2]), h([2, 1])]).size).toBe(6);
  });
  it("survives the trip as JSON", () => {
    const r = rec({ props: { t: "Işık 😀", n: 1.5, l: ["a", null] }, body: "ğ\u2028\n" });
    expect(s(parseRecord(JSON.parse(JSON.stringify(r)))!)).toEqual(s(r));
  });
});

describe("merge", () => {
  const both = (a: ItemRecord, b: ItemRecord, from = true) => {
    const [m, n] = [merge(a, b, from ? base : undefined), merge(b, a, from ? base : undefined)];
    expect(s(m)).toEqual(s(n));
    expect(m.name).toBe(n.name);
    return m;
  };

  it("takes the side that changed, whichever is newer", () => {
    const m = both(rec({ props: { title: "New" }, mtime: 2 }), rec({ body: "review", mtime: 9 }));
    expect(m).toMatchObject({ props: { title: "New" }, body: "review" });
  });

  it("keeps edits to different properties from both sides, also a removal", () => {
    const from = rec({ props: { status: "ordered", grade: 1, note: "x" } });
    const phone = rec({ props: { status: "ordered", grade: 5 }, mtime: 2 });
    const laptop = rec({ props: { status: "arrived", grade: 1, note: "x" }, mtime: 3 });
    for (const m of [merge(phone, laptop, baseOf(from)), merge(laptop, phone, baseOf(from))]) expect(m.props).toEqual({ status: "arrived", grade: 5 });
  });

  it("takes the newer value when both changed one property, but never an empty one", () => {
    expect(both(rec({ props: { title: "A" }, mtime: 2 }), rec({ props: { title: "B" }, mtime: 3 })).props).toEqual({ title: "B" });
    expect(both(rec({ props: { title: "A" }, mtime: 2 }), rec({ props: { title: null }, mtime: 3 })).props).toEqual({ title: "A" });
    expect(both(rec({ props: { a: 1 }, mtime: 2 }), rec({ props: { b: 2 }, mtime: 3 }), false).props).toEqual({ a: 1, b: 2 });
  });

  it("puts lines that only one side has where that side had them", () => {
    const from = "## Remarks\n\n## Quotes\n\n## Notes";
    const m = merge(rec({ body: from.replace("## Quotes", "Good\n\n## Quotes"), mtime: 1 }), rec({ body: `${from}\nAsk Ali`, mtime: 2 }));
    expect(m.body).toBe("## Remarks\n\nGood\n\n## Quotes\n\n## Notes\nAsk Ali\n");
  });

  it("keeps every line of both, in order, and changes nothing when an original is merged in again", () => {
    let seed = 1;
    const rnd = (n: number) => Math.floor(((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000) * n);
    const text = () => Array.from({ length: rnd(8) }, () => ["", "a", "b", "## R", "- x", "  c"][rnd(6)]).join("\n");
    const lines = (t: string) => t.split("\n").map((l) => l.trim()).filter(Boolean);
    for (let n = 0; n < 5000; n++) {
      const [a, b] = [rec({ body: text(), mtime: rnd(2) }), rec({ body: text(), mtime: rnd(2) })];
      const m = merge(a, b);
      const what = JSON.stringify([a.body, b.body]);
      expect(s(merge(b, a)), what).toEqual(s(m));
      for (const x of [a, b]) {
        let found = 0;
        const want = lines(x.body);
        for (const l of lines(m.body)) if (l === want[found]) found++;
        expect(found, what).toBe(want.length);
        for (const mtime of [-1, 9]) expect(s(merge({ ...m, mtime }, x)), what).toEqual(s(m));
      }
    }
  });

  it("does the same for notes too long to compare line by line", () => {
    const long = (c: string) => Array.from({ length: 2300 }, (_, i) => c + i).join("\n");
    const [a, b] = [rec({ body: long("a"), mtime: 1 }), rec({ body: long("b"), mtime: 2 })];
    const m = merge(a, b);
    expect(m.body).toContain(a.body);
    expect(m.body).toContain(b.body);
    for (const x of [a, b]) for (const mtime of [0, 9]) expect(s(merge({ ...m, mtime }, x))).toEqual(s(m));
  });
});

describe("what the other device sends", () => {
  it("is refused when a field is missing or has the wrong type", () => {
    for (const bad of [null, 1, "x", [], {}, { ...rec(), id: "" }, { ...rec(), id: "x".repeat(301) }, { ...rec(), props: [] }, { ...rec(), props: null }, { ...rec(), body: 1 }, { ...rec(), mtime: "1" }, { ...rec(), mtime: null }])
      expect(parseRecord(bad)).toBeNull();
  });
  it("can't choose a folder or change prototypes", () => {
    const r = parseRecord(JSON.parse('{"id":"x","name":"../../.obsidian/app","body":"","mtime":1,"props":{"__proto__":{"y":1},"a":null,"b":false}}'))!;
    expect(r.name).not.toMatch(/[\\/]|^\./);
    expect(r.props).toEqual({ b: false });
    expect((r.props as { y?: number }).y).toBeUndefined();
  });
});

describe("file names", () => {
  it("keeps Turkish letters and drops what file systems or links refuse", () => {
    expect(safeName("İstanbul: Hatıralar [1/2] #1?")).toBe("İstanbul Hatıralar 1 2 1");
    expect([safeName(".."), safeName(" ??? ")]).toEqual(["Untitled", "Untitled"]);
  });
  it("avoids names Windows reserves", () => expect(safeName("Nul")).not.toMatch(/^nul$/i));
  it("stays valid when it cuts a long title", () => {
    expect(safeName("a".repeat(119) + "😀")).not.toMatch(/\p{Cs}/u);
    // Android and Linux allow 255 bytes, including ".md".
    expect(new TextEncoder().encode(safeName("漢".repeat(120)) + ".md").length).toBeLessThanOrEqual(255);
  });
});
