import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ItemData } from "../src/item";
import { canLabel } from "../src/labels";
import * as lookup from "../src/lookup";
import { stampOf } from "../src/sync-core";
import { splitNote } from "../src/template";
import { Device, Link, wait } from "./device";

const [X, Y] = ["9789750719387", "9780306406157"];
const PATH = "Store/Items/T.md";
const OTHER = "Store/Items/U.md";
const note = (props: object = {}, body = "text") =>
  `---\n${Object.entries({ type: "store-item", title: "T", barcode: X, ...props }).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${JSON.stringify(v)}\n`).join("")}---\n${body}`;
const props = (d: Device, path = d.notes()[0]) => splitNote(d.text(path) ?? "").props;
const column = (value: string) => [{ name: "column", value }];

/** A hub with two scanners connected at once. The second one still has an old LAN Link. */
let hub: Device;
let b: Device;
let c: Device;
let links: Link[];
const all = () => [hub, b, c];
const connect = async (on: boolean) => {
  links.forEach((l) => l.set(on));
  await wait(on ? 30_000 : 500);
};
/** What is found out about a barcode. Without a title, it is unknown. */
const known = (answer: (code: string) => Partial<ItemData> | null, ms = 0) =>
  vi.spyOn(lookup, "lookUp").mockImplementation(async (code) => {
    await new Promise((done) => window.setTimeout(done, ms));
    const found = answer(code);
    return found && { barcode: code, ...found };
  });

beforeEach(async () => {
  vi.useFakeTimers();
  links = [new Link(), new Link()];
  [hub, b, c] = [new Device(links, 0), new Device([links[0]], 1), new Device(links[1], 1)];
  for (const d of all()) {
    d.vault.slow = true;
    d.settings.lookUp = true;
  }
  await connect(true);
});
afterEach(() => {
  all().forEach((d) => d.sync.detach());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a hub with two scanners", () => {
  it("passes changes and deletions on from one to the other", async () => {
    await b.write(PATH, note());
    await wait();
    expect(c.text(PATH)).toContain("text");
    await c.write(PATH, note({}, "text\nfrom c"));
    await wait();
    expect(b.text(PATH)).toContain("from c");
    await b.remove(PATH);
    await wait();
    expect(all().map((d) => d.notes())).toEqual([[], [], []]);
    await c.write(PATH, note({}, "brought back"));
    await wait();
    expect(all().map((d) => d.notes())).toEqual([[PATH], [PATH], [PATH]]);
  });

  it("tells everyone about deletions made shortly after each other on different devices", async () => {
    await hub.write(PATH, note());
    await hub.write(OTHER, note({ title: "U", barcode: Y }));
    await wait();
    await b.remove(PATH);
    await wait(1500);
    await hub.remove(OTHER); // b's deletion arrives before this one was sent
    await wait(60_000);
    expect(all().map((d) => d.notes())).toEqual([[], [], []]);
  });

  it("deletes everywhere, also when a device syncs at that very moment", async () => {
    for (let ms = 0; ms < 6; ms++) {
      await hub.write(PATH, note());
      await wait();
      await b.remove(PATH);
      await wait(2500 + ms);
      c.sync.syncNow();
      await wait(60_000);
      expect(all().map((d) => d.notes()), `after ${ms} ms`).toEqual([[], [], []]);
    }
  });

  it("settles when an barcode is taken away while the other device is sending the note", async () => {
    await hub.write(PATH, note({ itemId: "u1" }));
    await wait();
    await hub.write(PATH, note({ itemId: "u1" }, "text\nmore"));
    await wait(2503);
    await b.write(PATH, note({ itemId: "u1", barcode: undefined }));
    await wait();
    await connect(false);
    await connect(true);
    expect(new Set(all().map((d) => String(stampOf(splitNote(d.text(PATH)!))))).size).toBe(1);
    expect(all().map((d) => props(d).barcode)).toEqual([undefined, undefined, undefined]);
  });

  it("makes no second note when a note whose barcode was taken away is sent twice in a row", async () => {
    await hub.write(PATH, note({ itemId: "u1" }));
    await wait();
    links[0].lose = (m, from) => {
      if (m.t === "store-item" && from === 0) links[0].inject(0, m);
      return false;
    };
    await hub.write(PATH, note({ barcode: undefined, itemId: "u1" }));
    await wait();
    expect(b.notes()).toHaveLength(1);
  });

  it("agrees with both in the end, whatever happens", async () => {
    for (let n = 1; n <= 60; n++) {
      let seed = n * 7919;
      const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
      const words: string[] = [];
      const item = { title: `T${n}`, barcode: undefined, itemId: `u${n}` };
      const path = `Store/Items/T${n}.md`;
      await hub.write(path, note(item, "start"));
      await wait(rnd() < 0.5 ? 30 : 20_000);
      for (let step = 0; step < 8; step++) {
        const d = all()[Math.floor(rnd() * 3)];
        const l = links[Math.floor(rnd() * 2)];
        const dice = rnd();
        if (dice < 0.6 && d.text(path)) {
          words.push(`w${step}`);
          await d.write(path, `${d.text(path)!}\nw${step}`);
        } else if (dice < 0.7) d.start();
        else if (dice < 0.85) l.set(!l.connected);
        else d.sync.syncNow();
        await wait([3, 60, 2505, 20_000][Math.floor(rnd() * 4)]);
      }
      await connect(false);
      await connect(true);
      const texts = all().map((d) => d.notes().filter((p) => p.startsWith(`Store/Items/T${n}`)).map((p) => splitNote(d.text(p)!)));
      expect(texts.map((t) => t.length), `seed ${n}`).toEqual([1, 1, 1]);
      expect(new Set(texts.map(([t]) => String(stampOf(t)))).size, `seed ${n}`).toBe(1);
      expect(texts[0][0].body.split("\n"), `seed ${n}`).toEqual(expect.arrayContaining(words));
    }
  });
});

describe("scanning for the hub", () => {
  beforeEach(() => [b, c].forEach((d) => d.sync.sendScansTo(d.sync.ready[0])));

  it("adds what two scanners send at once, also to an empty store and with equal titles", async () => {
    known(() => ({ title: "Same" }));
    const first = Promise.all([b.sync.scan(X), c.sync.scan(Y)]);
    await wait(5000);
    expect((await first).map((r) => r.state)).toEqual(["added", "added"]);
    const second = Promise.all([b.sync.scan(X), c.sync.scan(X)]);
    await wait(5000);
    expect((await second).map((r) => r.state)).toEqual(["exists", "exists"]);
    // Both counted, on top of the one that came with adding it.
    expect((await second).map((r) => r.stock).sort()).toEqual([2, 3]);
    expect(hub.notes()).toHaveLength(2);
  });

  it("makes one note when an item arrives while its photo is being downloaded", async () => {
    hub.settings.savePhotos = true;
    vi.stubGlobal("fetch", async () => {
      await new Promise((done) => window.setTimeout(done, 5000));
      return new Response("");
    });
    known(() => ({ title: "T", photos: ["https://example.com/a.jpg"] }));
    void hub.store.addCode(X);
    await b.write(PATH, note({}, "mine"));
    await wait(60_000);
    vi.unstubAllGlobals();
    expect(all().map((d) => d.notes().length)).toEqual([1, 1, 1]);
  });

  it("looks a code up once, however often the connection drops", async () => {
    const ask = known(() => ({ title: "T" }), 4000);
    const answer = b.sync.scan(X);
    for (let i = 0; i < 4; i++) {
      await wait(300);
      links[0].set(false);
      await wait(200);
      links[0].set(true);
    }
    await wait();
    expect(await answer).toMatchObject({ state: "added", title: "T" });
    expect([ask.mock.calls.length, hub.sync.scans.length]).toEqual([1, 1]);
  });

  it("writes the scanner's labels on it, and moves what was there already", async () => {
    known(() => ({ title: "T" }));
    for (const value of ["3", "A4"]) {
      b.sync.setLabels(b.sync.me, column(value));
      void b.sync.scan(X);
      await wait();
    }
    expect(all().map((d) => props(d).column)).toEqual(["A4", "A4", "A4"]);
  });

  it("writes the last label on something that was scanned twice before it got a name", async () => {
    known(() => null);
    for (const value of ["3", "5"]) {
      b.sync.setLabels(b.sync.me, column(value));
      void b.sync.scan(X);
      await wait(1000);
    }
    await hub.write(PATH, note());
    hub.sync.solve(X, hub.vault.getFileByPath(PATH)! as never);
    await wait();
    expect(props(hub).column).toBe(5);
  });

  it("is done with an unknown scan, labels included, when it was named on the scanner", async () => {
    known(() => null);
    b.sync.setLabels(b.sync.me, column("7"));
    void b.sync.scan(X);
    await wait(1000);
    await b.write(PATH, note());
    await wait();
    expect(hub.sync.scans.map((s) => s.state)).toEqual(["added"]);
    expect(props(hub).column).toBe(7);
  });
});

describe("scanning a barcode for a form on the hub", () => {
  /** What the scanner's window was opened with. */
  const opened = (d: Device) => d.openScanner.mock.lastCall?.[1] as { title: string; done(code: string | null): void };
  const ask = async (k = 0) => {
    const done = vi.fn();
    const stop = hub.sync.readOn(hub.sync.others()[k], done);
    await wait(500);
    return { done, stop };
  };

  it("opens the scanner of that device only, and brings the number back without adding it", async () => {
    const { done } = await ask();
    expect(c.openScanner).not.toHaveBeenCalled();
    opened(b).done(X);
    await wait(500);
    expect(done.mock.calls).toEqual([[X]]);
    expect([hub.sync.scans, b.sync.scans, all().flatMap((d) => d.notes()), b.sync.target]).toEqual([[], [], [], null]);
  });

  it("says when nothing was scanned", async () => {
    const { done } = await ask();
    opened(b).done(null);
    await wait(500);
    expect(done.mock.calls).toEqual([[null]]);
  });

  it("brings the number back once after the connection was lost while the camera was open", async () => {
    const { done } = await ask();
    await connect(false);
    opened(b).done(X);
    await connect(true);
    await connect(false);
    await connect(true);
    expect(done.mock.calls).toEqual([[X]]);
    expect(b.openScanner).toHaveBeenCalledTimes(1);
  });

  it("closes the scanner there when the form is closed, unless it was done", async () => {
    const first = await ask();
    first.stop();
    await wait(500);
    expect(b.closeScanner).toHaveBeenCalledTimes(1);
    opened(b).done(X);
    await wait(500);
    expect(first.done).not.toHaveBeenCalled();
    const second = await ask();
    opened(b).done(X);
    await wait(500);
    second.stop();
    await wait(500);
    expect(b.closeScanner).toHaveBeenCalledTimes(1);
  });

  it("closes the scanner there also after it reconnected", async () => {
    const { stop } = await ask();
    await connect(false);
    await connect(true);
    stop();
    await wait(500);
    expect(b.closeScanner).toHaveBeenCalledTimes(1);
  });

  it("takes an answer only from the device that was asked, and only a barcode", async () => {
    const { done } = await ask();
    const { k } = links[0].sent.find(({ m }) => m.t === "read")!.m;
    links[1].inject(1, { t: "code", k, code: Y });
    await wait(500);
    expect(done).not.toHaveBeenCalled();
    links[0].inject(1, { t: "code", k, code: { evil: 1 } });
    await wait(500);
    expect(done.mock.calls).toEqual([[null]]);
  });

  it("knows which devices can do it", async () => {
    expect(hub.sync.others().map((p) => p.reads)).toEqual([true, true]);
    links[0].inject(1, { t: "hello", v: 1, from: b.sync.me, auto: true, re: true });
    await wait(500);
    expect(hub.sync.others().map((p) => p.reads)).toEqual([false, true]);
  });
});

describe("labels", () => {
  const both = () => [hub, b].map((d) => d.sync.labelsOf(b.sync.me).list);

  it("are the same on the hub and the scanner after both changed them", async () => {
    hub.sync.setLabels(b.sync.me, column("1"));
    b.sync.setLabels(b.sync.me, column("2"));
    await wait(1000);
    expect(both()[0]).toEqual(both()[1]);
    await connect(false);
    hub.sync.setLabels(b.sync.me, column("3"));
    await wait(10);
    b.sync.setLabels(b.sync.me, column("4"));
    b.start();
    await connect(true);
    expect(both()).toEqual([column("4"), column("4")]);
  });

  it("can't replace what a note is, or lists the user keeps", () => {
    for (const name of ["type", "Barcode", "stock", "minStock", "sellPrice", "__proto__", "tags", "Aliases", "cssclasses", "a: b", "", "x".repeat(41)]) expect(canLabel(name), name).toBe(false);
    for (const name of ["column", "Raf no", "sütun", "ı"]) expect(canLabel(name), name).toBe(true);
  });
});
