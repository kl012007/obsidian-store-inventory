import { describe, expect, it } from "vitest";
import { baseOf, baseTag, ItemRecord, Joiner, merge, parseRecord, plan, safeName, Side, stampOf, toParts } from "../src/sync-core";

const rec = (r: Partial<ItemRecord> = {}): ItemRecord => ({ id: "x", name: "Book", props: { title: "T" }, body: "start", mtime: 1, ...r });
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

describe("plan", () => {
  const [old, changed, other] = [start, rec({ body: "changed" }), rec({ body: "other" })];
  /** One side: the item it has or deleted, and the version it remembers agreeing on. */
  const side = (has: ItemRecord | null, agreed: ItemRecord | null = start, deleted?: ItemRecord): Side => ({
    notes: has ? { x: s(has) } : {},
    dead: deleted ? { x: { at: 5, s: s(deleted) } } : {},
    tags: agreed ? { x: baseTag(baseOf(agreed)) } : {},
  });
  const go = (mine: Side, theirs: Side, agreed: ItemRecord | null = start, deletions = true) => plan(mine, theirs, agreed ? { x: baseOf(agreed) } : {}, deletions);

  it("asks for new notes and for ones changed over there, not for ones changed only here", () => {
    expect(go(side(null), side(old), null).want).toEqual(["x"]);
    expect(go(side(old), side(changed)).want).toEqual(["x"]);
    expect(go(side(changed), side(old)).want).toEqual([]);
    expect(go(side(changed), side(other)).want).toEqual(["x"]);
    expect(go(side(old), side(old)).equal).toEqual(["x"]);
  });

  it("asks anyway when the two remember different versions", () => {
    expect(go(side(changed), side(old, changed)).want).toEqual(["x"]);
    expect(go(side(changed), side(old, null)).want).toEqual(["x"]);
  });

  it("removes a item only if this copy is what was deleted there, and deletions are on", () => {
    expect(go(side(old), side(null, start, old)).remove).toEqual(["x"]);
    expect(go(side(old), side(null, start, old), null).remove).toEqual(["x"]);
    expect(go(side(changed), side(null, start, old)).remove).toEqual([]);
    expect(go(side(old), side(null, start, old), start, false).remove).toEqual([]);
    expect(go(side(old), side(null)).remove).toEqual([]); // just missing over there
  });

  it("brings a deleted item back only if theirs isn't what was deleted", () => {
    expect(go(side(null, start, old), side(old)).want).toEqual([]);
    expect(go(side(null, start, old), side(changed)).want).toEqual(["x"]);
    expect(go(side(null, null, old), side(changed, null), null).want).toEqual(["x"]);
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
    const from = rec({ props: { status: "to read", rating: 1, note: "x" } });
    const phone = rec({ props: { status: "to read", rating: 5 }, mtime: 2 });
    const laptop = rec({ props: { status: "reading", rating: 1, note: "x" }, mtime: 3 });
    for (const m of [merge(phone, laptop, baseOf(from)), merge(laptop, phone, baseOf(from))]) expect(m.props).toEqual({ status: "reading", rating: 5 });
  });

  it("takes the newer value when both changed one property, but never an empty one", () => {
    expect(both(rec({ props: { title: "A" }, mtime: 2 }), rec({ props: { title: "B" }, mtime: 3 })).props).toEqual({ title: "B" });
    expect(both(rec({ props: { title: "A" }, mtime: 2 }), rec({ props: { title: null }, mtime: 3 })).props).toEqual({ title: "A" });
    expect(both(rec({ props: { a: 1 }, mtime: 2 }), rec({ props: { b: 2 }, mtime: 3 }), false).props).toEqual({ a: 1, b: 2 });
  });

  it("puts lines that only one side has where that side had them", () => {
    const from = "## Review\n\n## Quotes\n\n## Notes";
    const m = merge(rec({ body: from.replace("## Quotes", "Good\n\n## Quotes"), mtime: 1 }), rec({ body: `${from}\nLent to Ali`, mtime: 2 }));
    expect(m.body).toBe("## Review\n\nGood\n\n## Quotes\n\n## Notes\nLent to Ali\n");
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

describe("long messages", () => {
  const wire = (x: unknown) => JSON.parse(JSON.stringify(x));
  const long = (c: string) => ({ t: "store-item", d: c.repeat(50_000) });

  it.each(["\\", "漢", "😀", '"', "ş"])("fit in 60 KB and come back whole in any order (%s)", (c) => {
    const parts = toParts(long(c), "k");
    for (const p of parts) expect(new TextEncoder().encode(JSON.stringify({ t: "app", id: "store-inventory", data: p })).length).toBeLessThan(60 * 1024);
    const joiner = new Joiner();
    const got = wire([...parts.slice(1), parts[0]]).map((p: any) => joiner.add(p));
    expect(got.pop()).toEqual(long(c));
    expect(got.every((x: unknown) => x === null)).toBe(true);
  });

  it("waits for a part that got lost and accepts it later, also with other messages in between", () => {
    const joiner = new Joiner();
    const [a, b] = [toParts(long("a"), "a") as any[], toParts(long("b"), "b") as any[]];
    for (const p of [...a.slice(0, -1), ...b.slice(0, -1), a[0]]) expect(joiner.add(p)).toBeNull();
    expect(joiner.add(a.at(-1))).toEqual(long("a"));
    expect(joiner.add(b.at(-1))).toEqual(long("b"));
  });

  it("ignores nonsense", () => {
    const joiner = new Joiner();
    for (const p of [{}, { k: "k", i: 0, n: 0, d: "" }, { k: "k", i: 2, n: 2, d: "" }, { k: "k", i: -1, n: 2, d: "" }, { k: "k", i: 0, n: 1e9, d: "" }, { k: "k", i: 0, n: 1, d: "{" }])
      expect(joiner.add(p)).toBeNull();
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
