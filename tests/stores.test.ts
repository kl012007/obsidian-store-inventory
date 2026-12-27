import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readSettings } from "../src/settings-data";
import { changeTerms, checkFolder, firstStore, folderFor, followTerms, newStore, readOffers, readStores, withTerms } from "../src/stores";
import * as lookup from "../src/lookup";
import { splitNote } from "../src/template";
import { Device, Link, wait } from "./device";

const [X, Y] = ["9789750719387", "9780306406157"];
const first = () => firstStore("TRY");
const main = first();
const depot = newStore([main], "Depot");
const secret = newStore([main, depot], "Secret", undefined, { sync: false });
const note = (title = "T", barcode = X, body = "text") => `---\ntype: "store-item"\ntitle: "${title}"\nbarcode: "${barcode}"\n---\n${body}`;

describe("the list of stores", () => {
  it("always has a first one, and drops what isn't one", () => {
    expect(readStores(undefined, first)).toMatchObject([{ id: "main", name: "Store", folder: "Store", names: "en", sync: true, template: "Item", currency: "TRY" }]);
    expect(readStores([depot, depot, { id: "x" }, null, { id: "__proto__", folder: "a" }], first).map((l) => l.id)).toEqual(["main", "depot"]);
    expect(readStores([main, depot], first)).toEqual([main, depot]);
  });
  it("gives the same id to the same name on every device", () => {
    expect(newStore([main], "Çizgi Roman").id).toBe(newStore([main, depot], "çizgi roman", "Elsewhere").id);
    expect(newStore([main, { ...depot, name: "Annex", folder: "Annex" }], "Depot").id).toBe("depot-2");
    expect(newStore([main], "漫画").id).toBeTruthy();
    expect(newStore([main], "!!!", "Odd").id).toBe("store");
  });
  it("keeps folders apart", () => {
    expect(folderFor(' My: "wish/list" #1. ')).toBe("My wish list 1");
    for (const bad of ["", "/", ".hidden", "a/.b", "store", "Store/Depot"]) expect(() => checkFolder(bad, [main]), bad).toThrow();
    expect(() => checkFolder("Shelves", [{ ...main, folder: "Shelves/One" }])).toThrow(/inside/);
    expect(checkFolder("Store 2", [main])).toBe("Store 2");
    expect(() => newStore([main, depot], "depot", "Other")).toThrow(/already/);
  });
  it("checks what other devices say", () => {
    expect(readOffers([{ id: "a", name: "A" }, { id: "../x", name: "B" }, { id: "c", name: " " }, 4, null])).toEqual([{ id: "a", name: "A", sync: true }]);
    expect(readOffers("x")).toEqual([]);
    expect(readOffers([{ id: "a", name: "A", currency: "₺", vat: 20, vatOnTop: true, low: 5, changed: 5 }])).toEqual([{ id: "a", name: "A", sync: true, currency: "TRY", vat: 20, vatOnTop: true, low: 5, changed: 5 }]);
  });
});

describe("how a store sells", () => {
  it("is kept, and checked", () => {
    const shop = withTerms(newStore([main], "Shop"), { currency: "EUR", vat: 10, low: 3 });
    expect(readStores([main, shop], first)[1]).toEqual(shop);
    const [odd] = readStores([{ ...main, currency: "lots", vat: 900, low: -2, changed: 1e18 }], first);
    for (const k of ["currency", "vat", "low", "changed"]) expect(odd).not.toHaveProperty(k);
  });
  it("follows the device where it was changed last", () => {
    const { changed: _, ...plain } = main;
    const shop = changeTerms(plain, { currency: "EUR", low: 4 });
    const offer = { id: "main", name: "x", sync: true, currency: "EUR", low: 4, changed: shop.changed };
    expect(followTerms(plain, offer)).toEqual(shop);
    expect(followTerms(shop, { id: "main", name: "x", sync: true })).toBeNull();
    expect(followTerms({ ...plain, sync: false }, offer)).toBeNull();
    expect(followTerms(plain, { ...offer, sync: false })).toBeNull();
    expect(changeTerms(shop, { currency: "EUR", low: 4 })).toBe(shop);
  });
  it("starts with a guess, which gives way to what somebody chose", () => {
    const chosen = changeTerms({ ...main, id: "main" }, { currency: "USD" });
    expect(chosen.changed).toBeGreaterThan(main.changed ?? 0);
    expect(followTerms(readSettings(null).stores[0], { ...chosen })).toMatchObject({ currency: "USD" });
  });
});

let link: Link;
let a: Device;
let b: Device;
beforeEach(() => {
  vi.useFakeTimers();
  link = new Link();
  vi.spyOn(lookup, "lookUp").mockImplementation(async (code) => ({ barcode: code, title: `Item ${code}` }));
});
afterEach(() => {
  for (const d of [a, b]) d?.syncs.forEach((s) => s.detach());
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const pair = async (mine = [main, depot, secret], theirs = [main, depot]) => {
  a = new Device(link, 0, { stores: mine, lookUp: true });
  b = new Device(link, 1, { stores: theirs, lookUp: true });
  link.set(true);
  await wait();
};
const run = async <T>(work: Promise<T>): Promise<T> => {
  await wait();
  return work;
};

describe("two stores on one device", () => {
  it("don't know about each other's things", async () => {
    a = new Device(null, 0, { stores: [main, depot], lookUp: true });
    const [one, two] = a.stores;
    expect(await run(one.addCode(X))).toMatchObject({ state: "added" });
    // The same item is no duplicate in the other one.
    expect(await run(two.addCode(X))).toMatchObject({ state: "added" });
    expect(await run(two.addCode(X, [], true))).toMatchObject({ state: "exists", stock: 2 });
    expect(a.notes()).toEqual([`Depot/Items/Item ${X}.md`, `Store/Items/Item ${X}.md`]);
    expect(a.notes().map((p) => splitNote(a.text(p)!).props.stock)).toEqual([2, 1]);
    expect([one, two].map((l) => l.entries().map((e) => e.path))).toEqual([[a.notes()[1]], [a.notes()[0]]]);
    await run(two.setUp());
    expect(a.text("Depot/Depot.base")).toContain("Depot");
    expect(a.text("Depot/Templates/Item.md")).toBeTruthy();
  });
  it("scan into the one that is in use", async () => {
    a = new Device(null, 0, { stores: [main, depot], lookUp: true });
    a.current = "depot";
    await run(a.sync.scan(X));
    // Here somebody can name it, so it isn't added by itself.
    expect(a.notes()).toEqual([]);
    expect(a.sync.scans[0]).toMatchObject({ into: "depot", state: "missing" });
    expect(a.sync.waiting(X, "depot")).toBe(1);
    const { file } = await run(a.stores[1].add({ title: "Tea", barcode: X }, { goods: { stock: 1 } }));
    a.sync.solve(X, file!);
    expect(a.sync.waiting(X, "depot")).toBe(0);
    expect(await run(a.sync.scan(X))).toMatchObject({ state: "exists", title: "Tea", stock: 2 });
  });
});

describe("syncing several stores", () => {
  it("keeps each to itself, and a private one here", async () => {
    await pair();
    await a.write("Store/Items/T.md", note("T", X, "in the first"));
    await a.write("Depot/Items/T.md", note("T", X, "in the second"));
    await a.write("Secret/Items/S.md", note("S", Y));
    await wait();
    expect(b.notes()).toEqual(["Depot/Items/T.md", "Store/Items/T.md"]);
    expect(b.text("Store/Items/T.md")).toContain("in the first");
    expect(b.text("Depot/Items/T.md")).toContain("in the second");
    expect(JSON.stringify(link.sent)).not.toContain(Y);
    // A deletion stays in its store.
    await b.remove("Depot/Items/T.md");
    await wait();
    expect(a.notes()).toEqual(["Secret/Items/S.md", "Store/Items/T.md"]);
  });
  it("sends nothing of a store that the other device doesn't have, and offers it", async () => {
    await pair([main, depot, secret], [main]);
    await a.write("Depot/Items/T.md", note());
    await wait();
    expect(b.notes()).toEqual([]);
    expect(link.sent.filter((s) => s.channel === "store-inventory/depot" && s.m.type !== "hello")).toEqual([]);
    expect(b.sync.offers).toEqual([{ id: "depot", name: "Depot", sync: true, from: "Device 0" }]);
    expect(a.sync.offers).toEqual([]);
  });
  it("can keep the first one private too, and still scan", async () => {
    await pair([{ ...main, sync: false }, depot], [main, depot]);
    await a.write("Store/Items/T.md", note());
    await a.write("Depot/Items/T.md", note());
    await wait();
    expect(b.notes()).toEqual(["Depot/Items/T.md"]);
    b.sync.sendScansTo(b.sync.ready[0]);
    expect(await run(b.sync.scan(Y))).toMatchObject({ state: "added" });
    expect(a.notes()).toContain(`Store/Items/Item ${Y}.md`);
    expect(b.notes()).toEqual(["Depot/Items/T.md"]);
  });
  it.each(Array.from({ length: 25 }, (_, i) => i + 1))("ends the same on both devices, whatever happens (%i)", async (first) => {
    let seed = first * 7919;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    await pair([main, depot], [main, depot]);
    const paths = ["Store", "Depot"].flatMap((l) => ["P", "Q"].map((t, i) => [`${l}/Items/${t}.md`, t, [X, Y][i], l] as const));
    for (let round = 0; round < 60; round++) {
      const d = random() < 0.5 ? a : b;
      const [path, title, barcode, store] = paths[Math.floor(random() * paths.length)];
      const dice = random();
      if (dice < 0.6) await d.write(path, note(title, barcode, `${store} ${round}`));
      else if (dice < 0.75 && d.text(path)) await d.remove(path);
      else if (dice < 0.9) link.set(!link.connected);
      await wait(Math.floor(random() * 6000));
    }
    link.set(false);
    await wait(1000);
    link.set(true);
    await wait(60_000);
    expect(a.notes()).toEqual(b.notes());
    for (const path of a.notes()) {
      expect(splitNote(a.text(path)!)).toEqual(splitNote(b.text(path)!));
      // Never a word from the other store.
      expect(a.text(path)).not.toContain(path.startsWith("Store") ? "Depot" : "Store");
    }
  });
});

describe("scanning for another device", () => {
  it("goes to the store that was chosen, on either device", async () => {
    await pair([main, depot, secret], [main]);
    b.sync.sendScansTo(b.sync.ready[0]);
    expect(b.sync.target?.stores.map((l) => l.id)).toEqual(["main", "depot", "secret"]);
    b.sync.setStoreFor(b.sync.me, "depot");
    expect(await run(b.sync.scan(X))).toMatchObject({ state: "added", message: "Added in Depot on Device 0" });
    expect(a.notes()).toEqual([`Depot/Items/Item ${X}.md`]);
    // The hub changes it, and the scanner's labels stay.
    b.sync.setLabels(b.sync.me, [{ name: "column", value: "3" }]);
    await wait();
    expect(a.sync.storeFor(b.sync.me)).toBe("depot");
    a.sync.setStoreFor(b.sync.me, "secret");
    await wait();
    await run(b.sync.scan(Y));
    expect(splitNote(a.text(`Secret/Items/Item ${Y}.md`)!).props.column).toBe(3);
    expect(a.sync.scans.map((s) => s.into)).toEqual(["secret", "depot"]);
    // Shared labels don't change the store either.
    a.sync.setShared([{ name: "row", value: "1" }], [b.sync.me]);
    await wait();
    expect(b.sync.storeFor(b.sync.me, b.sync.target!.stores)).toBe("secret");
    expect(b.notes()).toEqual([]);
  });
  it("adds nothing if that store is gone", async () => {
    await pair([main, depot], [main]);
    b.sync.sendScansTo(b.sync.ready[0]);
    const answer = vi.spyOn(b.sync as any, "scanAnswer");
    b.tell("scan", { code: X, k: "k", labels: { n: 0, list: [] }, into: "gone" });
    await wait();
    expect(a.notes()).toEqual([]);
    expect(answer.mock.calls.at(-1)?.[1]).toMatchObject({ k: "k", state: "failed" });
  });
  it("goes to the first one if none is named", async () => {
    await pair([main, depot], [main]);
    b.tell("scan", { code: X, k: "k", labels: { n: 0, list: [] } });
    await wait();
    expect(a.notes()).toEqual([`Store/Items/Item ${X}.md`]);
  });
});

describe("moving a store to another folder", () => {
  /** As the plugin does it: first the setting, then the files. */
  const move = (d: Device, folder: string) => {
    const old = d.store.folder;
    d.settings.stores = d.settings.stores.map((l) => (l.id === "main" ? { ...l, folder } : l));
    return run(d.store.moveFrom(old));
  };
  const photo = (folder: string) => `---\ntype: "store-item"\ntitle: "C"\nbarcode: "${Y}"\nphoto: "[[${folder}/Photos/c.jpg]]"\nreceived: 2\nstock: 2\n---\nSee [[${folder}/Items/T|that]] and [it](${encodeURI(folder)}/Items/T.md)`;
  const fill = async () => {
    a = new Device(null, 0, { stores: [main, depot], lookUp: true });
    await run(a.store.setUp());
    await a.write("Store/Items/T.md", note());
    await a.write("Store/Items/C.md", photo("Store"));
    a.vault.folders.add("Store/Photos");
    await run(a.vault.create("Store/Photos/c.jpg", new ArrayBuffer(3)));
    await wait();
  };
  const all = () => a.store.entries().map((e) => e.path).sort();

  it("takes everything along", async () => {
    await fill();
    expect(await move(a, "My shops/Shop 1")).toBe(2);
    expect(all()).toEqual(["My shops/Shop 1/Items/C.md", "My shops/Shop 1/Items/T.md"]);
    expect(a.text("My shops/Shop 1/Items/C.md")).toBe(photo("My shops/Shop 1"));
    expect(a.text("My shops/Shop 1/Shop 1.base")).toContain('inFolder("My shops/Shop 1")');
    expect([...a.vault.files.keys()].filter((p) => p.startsWith("Store/"))).toEqual([]);
  });
  it("goes back to notes that were left behind, without losing changes", async () => {
    await fill();
    await a.write("Store/Templates/Item.md", "My template");
    // Another folder was set by hand, and the notes stayed.
    a.settings.stores = [{ ...main, folder: "New" }, depot];
    a.store.changed();
    await run(a.store.setUp());
    expect(all()).toEqual([]);
    expect(await move(a, "Store")).toBe(0);
    expect(all()).toEqual(["Store/Items/C.md", "Store/Items/T.md"]);
    expect(a.text("Store/Templates/Item.md")).toBe("My template");
    expect([...a.vault.files.keys()].filter((p) => p.startsWith("New/"))).toEqual([]);
  });
  it("never overwrites what is in the new folder", async () => {
    await fill();
    await a.write("Other/Items/T.md", note("Mine", "9780441172719"));
    await a.write("Other/Store.base", "my own");
    await wait();
    expect(await move(a, "Other")).toBe(2);
    expect(all()).toEqual(["Other/Items/C.md", "Other/Items/T 2.md", "Other/Items/T.md"]);
    expect(a.text("Other/Items/T.md")).toContain("Mine");
    expect(a.text("Other/Store.base")).toBe("my own");
  });
  it("doesn't pile up equal tables", async () => {
    await fill();
    const table = (folder: string) => `mine: file.inFolder("${folder}")`;
    await a.write("Store/Store.base", table("Store"));
    await a.write("Store/Orders.base", table("Store"));
    await a.write("Other/Other.base", table("Other"));
    await a.write("Other/Orders.base", table("Other"));
    await wait();
    await move(a, "Other");
    expect([...a.vault.files.keys()].filter((p) => p.endsWith(".base")).sort()).toEqual(["Other/Orders.base", "Other/Other.base"]);
    expect(a.text("Other/Other.base")).toBe(table("Other"));
  });
  it("works into a folder inside it, and out again", async () => {
    await fill();
    expect(await move(a, "Store/Deep")).toBe(2);
    expect(all()).toEqual(["Store/Deep/Items/C.md", "Store/Deep/Items/T.md"]);
    expect(await move(a, "Store")).toBe(2);
    expect(all()).toEqual(["Store/Items/C.md", "Store/Items/T.md"]);
    expect(a.text("Store/Items/C.md")).toBe(photo("Store"));
  });
  it("repairs a folder that was renamed without the plugin noticing", async () => {
    await fill();
    a.vault.rename(a.vault.getAbstractFileByPath("Store") as never, "Dükkân");
    await wait();
    expect(all()).toEqual([]);
    await move(a, "Dükkân");
    expect(all()).toHaveLength(2);
    expect(a.text("Dükkân/Items/C.md")).toContain("[[Dükkân/Photos/c.jpg]]");
    expect(a.text("Dükkân/Dükkân.base")).toContain('inFolder("Dükkân")');
  });
  it("repairs it as well after an empty store was made in the old place", async () => {
    await fill();
    a.vault.rename(a.vault.getAbstractFileByPath("Store") as never, "Dükkân");
    await wait();
    await run(a.store.setUp());
    expect(all()).toEqual([]);
    await move(a, "Dükkân");
    expect(all()).toHaveLength(2);
    expect(a.text("Dükkân/Items/C.md")).toBe(photo("Dükkân"));
    expect(a.text("Dükkân/Dükkân.base")).toContain('inFolder("Dükkân")');
    expect(a.text("Store/Store.base")).toBeUndefined();
    expect(a.vault.folders.has("Store")).toBe(false);
  });
  it("is no deletion or change for the other device", async () => {
    await pair([main], [main]);
    await a.write("Store/Items/T.md", note());
    await wait();
    const before = b.text("Store/Items/T.md");
    a.sync.detach();
    await move(a, "Moved");
    a.sync.attach();
    await wait();
    a.sync.syncNow();
    await wait();
    expect(a.notes()).toEqual(["Moved/Items/T.md"]);
    expect(b.notes()).toEqual(["Store/Items/T.md"]);
    expect(b.text("Store/Items/T.md")).toBe(before);
    await b.write("Store/Items/T.md", note("T", X, "changed there"));
    await wait();
    expect(a.text("Moved/Items/T.md")).toContain("changed there");
  });
});
