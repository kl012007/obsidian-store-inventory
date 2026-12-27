import { describe, expect, it } from "vitest";
import { canLabel, labelProps, laterOf, readLabels, step } from "../src/labels";

describe("labels", () => {
  it("can't stand in for what an item is or how many there are", () => {
    for (const no of ["stock", "Barcode", "minStock", "sellPrice", "itemId", "tags", "__proto__", "a:b", ""]) expect(canLabel(no), no).toBe(false);
    for (const yes of ["shelf", "raf", "Sütun 2", "location"]) expect(canLabel(yes), yes).toBe(true);
  });
  it("become properties, with numbers as numbers", () => {
    expect(labelProps([{ name: "shelf", value: "3" }, { name: "box", value: "007" }, { name: "row", value: " " }])).toEqual({ shelf: 3, box: "007" });
  });
  it("go one further", () => {
    expect(["3", "A2", "B", "09", ""].map((v) => step(v, 1))).toEqual(["4", "A3", "C", "10", "1"]);
    expect(["3", "A2", "B", "0"].map((v) => step(v, -1))).toEqual(["2", "A1", "A", "0"]);
  });
  it("end up the same on both devices", () => {
    const [a, b] = [{ n: 2, list: [{ name: "shelf", value: "1" }] }, { n: 2, list: [{ name: "shelf", value: "2" }] }];
    expect(laterOf(a, b)).toEqual(laterOf(b, a));
    expect(laterOf({ ...a, n: 3 }, b).n).toBe(3);
    expect(readLabels({ n: 1, list: [{ name: "stock", value: "9" }, { name: "shelf", value: "1" }, null] })).toEqual({ n: 1, list: [{ name: "shelf", value: "1" }] });
    expect(readLabels("x")).toBeNull();
  });
});
